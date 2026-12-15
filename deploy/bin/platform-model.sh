#!/usr/bin/env bash
# =============================================================================
# The Platform model — the deployment's ONE model (Amazon Bedrock or
# self-hosted), read, validated and resolved in ONE place for every target.
# =============================================================================
# SOURCED, not run (k8s-resources.sh and gen-env-secrets.sh source it; the
# contract suite drives it directly). Functions only; bash 3.2 portable.
#
# Settings (.env):
#   PLATFORM_MODEL_ENABLED             true | false, exactly. Required.
#   PLATFORM_MODEL_BACKEND             bedrock | self-hosted, exactly. Required when enabled.
#   AI_BEDROCK_PROFILES                inference profile ids (bedrock). Empty = Haiku 5.5 +
#                                      Sonnet 5.5 in AWS_REGION's geography; `global.` refused.
#                                      The first entry is the default model.
#   PLATFORM_MODEL_SCHEDULE_ENABLED    true | false | empty (= the backend's default:
#                                      off for bedrock, on for self-hosted)
#   PLATFORM_MODEL_SCHEDULE_TIMEZONE / _UP / _DOWN
#                                      IANA zone / `M H * * <dow>` crons, same dow,
#                                      DOWN later than UP. Ignored when the schedule is off.
#   PLATFORM_MODEL_MONTHLY_BUDGET_USD  AWS Budget on Bedrock spend (bedrock only).
#   OPENAI_COMPATIBLE_MODELS / _CONTEXT_TOKENS / _BASE_URL / _NAME / _API_KEY
#                                      self-hosted overrides of the per-target defaults.
#   OFFERS_SENTIMENT_ENABLED           true | false (default true): message's offers
#                                      sentiment, which runs on the Platform model.
#   OFFERS_SENTIMENT_MAX_PER_HOUR      positive whole number (default 200).
#
# These are kept OUT of the shared app-env (pb_split_app_env drops them) and
# reach ONLY pipeline, plugin and ask-agent, through the env file this writes:
# message and reporting have no Bedrock role and no self-hosted model.
#
# The schedule is resolved HERE, once, and fed to both the self-hosted
# CronJobs' `suspend` and the services, which refuse a missing value. The
# CronJobs fire 30 minutes BEFORE the window opens (the model is warm at the
# opening minute) and 15 minutes AFTER it closes (requests in flight finish);
# the services refuse new requests outside the window itself.
# =============================================================================

# The services that receive the Platform model's env (and, on eks, the Bedrock grant).
# shellcheck disable=SC2034
PB_PLATFORM_MODEL_SERVICES="pipeline plugin ask-agent"

# ask-agent's internal Bedrock proxy, for the pods that call the Platform model
# on Bedrock WITHOUT AWS credentials of their own: message on every target, and
# plugin on ec2. By the same address as every other in-namespace call: the k8s
# Service DNS, or the compose service name and port on docker.
PB_PLATFORM_MODEL_BEDROCK_PROXY_URL="http://ask-agent.pipeline-builder.svc.cluster.local:3000/internal/bedrock"
PB_PLATFORM_MODEL_BEDROCK_PROXY_URL_DOCKER="http://ask-agent:3000/internal/bedrock"

# Env cloud keys: the services never use them — an organization's own key comes
# from the request or the org's saved key only, and the Platform model is
# exactly the chosen backend. Refused whenever set, so the deploy fails first.
PB_PLATFORM_MODEL_CLOUD_KEYS="ANTHROPIC_API_KEY OPENAI_API_KEY GOOGLE_GENERATIVE_AI_API_KEY XAI_API_KEY AWS_BEARER_TOKEN_BEDROCK"

# _pb_pm_value <env_file> <KEY> — the last `KEY=` line's value, one layer of
# matching quotes stripped (as `source` would). Empty when absent.
_pb_pm_value() {
  grep -E "^$2=" "$1" 2>/dev/null | tail -1 | cut -d= -f2- \
    | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"
}

# pb_platform_model_default_profiles <region> — Haiku 5.5 then Sonnet 5.5 in
# the region's inference-profile geography. Returns 1 for a region with no
# known geography (the operator lists profiles explicitly then).
pb_platform_model_default_profiles() {
  local _geo
  case "$1" in
    us-gov-*) _geo=us-gov ;;
    us-*)     _geo=us ;;
    eu-*)     _geo=eu ;;
    ap-*)     _geo=apac ;;
    *) return 1 ;;
  esac
  printf '%s.anthropic.claude-haiku-5-5,%s.anthropic.claude-sonnet-5-5' "$_geo" "$_geo"
}

# _pb_pm_minutes <cron> — minutes-of-day of a `M H * * <dow>` cron, or return 1.
# Prints "<minutes> <dow>".
_pb_pm_window_cron() {
  printf '%s\n' "$1" | awk '
    NF != 5 { exit 1 }
    $1 !~ /^[0-9]+$/ || $2 !~ /^[0-9]+$/ { exit 1 }
    $1 + 0 > 59 || $2 + 0 > 23 { exit 1 }
    $3 != "*" || $4 != "*" { exit 1 }
    $5 !~ /^(\*|[0-7](-[0-7])?(,[0-7](-[0-7])?)*)$/ { exit 1 }
    { print ($2 * 60 + $1), $5 }'
}

# pb_platform_model_env <env_file> <eks|ec2|minikube|docker> [out_file] [plugin_out_file] [message_out_file]
#
# Validate the settings; on success export PB_PLATFORM_MODEL_{ENABLED,BACKEND,
# SELF_HOSTED,SCHEDULE_ENABLED,SCHEDULE_SUSPEND,SCHEDULE_TIMEZONE,SCALE_UP,
# SCALE_DOWN,MONTHLY_BUDGET_USD} and PB_AI_BEDROCK_PROFILES, and write the
# three services' env (KEY=VALUE, unquoted) to out_file when given, and
# plugin's OWN extra env to plugin_out_file (always written, possibly empty):
# on ec2 with backend=bedrock, PLATFORM_MODEL_BEDROCK_PROXY_URL — plugin has no
# IMDS there (it shares a network namespace with buildkitd running tenant `RUN`
# steps), so its Bedrock calls go through ask-agent's authenticated proxy.
# message_out_file is message's OWN env (always written): OFFERS_SENTIMENT_ENABLED
# and OFFERS_SENTIMENT_MAX_PER_HOUR (offers sentiment runs on the Platform model)
# and, for backend=bedrock on EVERY target, the proxy URL — message never holds
# AWS credentials. Reads the
# .env file ITSELF, never the shell: a stale exported value must not decide.
pb_platform_model_env() {
  local _f="$1" _target="$2" _out="${3:-}" _plugin_out="${4:-}" _message_out="${5:-}" _bad=0 _k _v
  local _proxy _sentiment _sentiment_max
  local _enabled _backend _profiles _p _list _sched _tz _up _down _upm _downm _updow _downdow _budget _region
  local _models _ctx _url _timeout="" _sse=""
  case "$_target" in
    eks|ec2|minikube|docker) ;;
    *) echo "ERROR: pb_platform_model_env: unknown target '$_target' (eks|ec2|minikube|docker)" >&2; return 1 ;;
  esac
  [ -f "$_f" ] || { echo "ERROR: $_f not found" >&2; return 1; }

  _enabled=$(_pb_pm_value "$_f" PLATFORM_MODEL_ENABLED)
  case "$_enabled" in
    true|false) ;;
    *) echo "ERROR: PLATFORM_MODEL_ENABLED must be exactly 'true' or 'false' (got '${_enabled}'). A plausible 'yes' would otherwise read as off." >&2
       return 1 ;;
  esac
  _backend=$(_pb_pm_value "$_f" PLATFORM_MODEL_BACKEND)
  if [ "$_enabled" = true ]; then
    case "$_backend" in
      bedrock|self-hosted) ;;
      *) echo "ERROR: PLATFORM_MODEL_BACKEND must be exactly 'bedrock' or 'self-hosted' while PLATFORM_MODEL_ENABLED=true (got '${_backend}')." >&2
         return 1 ;;
    esac
  else
    _backend=""
  fi

  for _k in $PB_PLATFORM_MODEL_CLOUD_KEYS; do
    if [ -n "$(_pb_pm_value "$_f" "$_k")" ]; then
      echo "ERROR: $_k is set in $_f — the services never use an env cloud key. An organization's own key goes in Settings > AI Providers (or the request); the deployment's own model is PLATFORM_MODEL_ENABLED / PLATFORM_MODEL_BACKEND." >&2
      _bad=1
    fi
  done

  # ---- backend/opt-in mismatches ----
  _profiles=$(_pb_pm_value "$_f" AI_BEDROCK_PROFILES)
  if [ -n "$_profiles" ] && [ "$_backend" != bedrock ]; then
    echo "ERROR: AI_BEDROCK_PROFILES is set but the Platform model is not Bedrock (PLATFORM_MODEL_ENABLED=$_enabled${_backend:+, PLATFORM_MODEL_BACKEND=$_backend}). Remove it, or choose PLATFORM_MODEL_BACKEND=bedrock." >&2
    _bad=1
  fi
  if [ "$_backend" != self-hosted ]; then
    for _k in OPENAI_COMPATIBLE_BASE_URL OPENAI_COMPATIBLE_MODELS OPENAI_COMPATIBLE_CONTEXT_TOKENS OPENAI_COMPATIBLE_NAME OPENAI_COMPATIBLE_API_KEY; do
      if [ -n "$(_pb_pm_value "$_f" "$_k")" ]; then
        echo "ERROR: $_k is set but the Platform model is not self-hosted. Remove it, or choose PLATFORM_MODEL_BACKEND=self-hosted." >&2
        _bad=1
      fi
    done
  fi
  _budget=$(_pb_pm_value "$_f" PLATFORM_MODEL_MONTHLY_BUDGET_USD)
  if [ -n "$_budget" ]; then
    if [ "$_backend" != bedrock ]; then
      echo "ERROR: PLATFORM_MODEL_MONTHLY_BUDGET_USD is an AWS Budget on Bedrock spend, but the Platform model is not Bedrock. Remove it." >&2
      _bad=1
    elif ! printf '%s' "$_budget" | grep -Eq '^[0-9]+(\.[0-9]{1,2})?$' || ! awk -v b="$_budget" 'BEGIN { exit !(b + 0 > 0) }'; then
      echo "ERROR: PLATFORM_MODEL_MONTHLY_BUDGET_USD must be a positive number of US dollars, e.g. 150 (got '$_budget')." >&2
      _bad=1
    fi
  fi

  # ---- Bedrock profiles ----
  _list=""
  if [ "$_backend" = bedrock ]; then
    _region=$(_pb_pm_value "$_f" AWS_REGION)
    [ -n "$_region" ] || _region=$(_pb_pm_value "$_f" AWS_DEFAULT_REGION)
    if [ -z "$_region" ]; then
      echo "ERROR: PLATFORM_MODEL_BACKEND=bedrock but .env has no AWS_REGION — the region the services call Bedrock in." >&2
      _bad=1
    elif [ -z "$_profiles" ]; then
      if ! _profiles=$(pb_platform_model_default_profiles "$_region"); then
        echo "ERROR: AWS_REGION=$_region has no known inference-profile geography (us, eu, apac, us-gov) — list the profiles in AI_BEDROCK_PROFILES." >&2
        _bad=1; _profiles=""
      fi
    fi
    for _p in $(printf '%s' "$_profiles" | tr ',' ' '); do
      case "$_p" in
        global.*|*/global.*)
          echo "ERROR: AI_BEDROCK_PROFILES: '$_p' is a global inference profile — it routes to any commercial region worldwide. Use a geographic one (us., eu., apac.)." >&2
          _bad=1 ;;
      esac
      _list="${_list:+$_list,}$_p"
    done
  fi

  # The proxy (ask-agent) and pipeline/plugin sign Bedrock calls themselves. On
  # eks that is Pod Identity and on ec2 the instance role; locally nothing but
  # the .env keys can, so without them every Platform-model call would fail.
  if [ "$_backend" = bedrock ]; then
    case "$_target" in
      minikube|docker)
        for _k in AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY; do
          if [ -z "$(_pb_pm_value "$_f" "$_k")" ]; then
            echo "ERROR: PLATFORM_MODEL_BACKEND=bedrock on $_target needs $_k in $_f — ask-agent (the Bedrock proxy), pipeline and plugin sign Bedrock calls with the .env AWS keys here." >&2
            _bad=1
          fi
        done ;;
    esac
  fi

  # ---- offers sentiment (message) ----
  _sentiment=$(_pb_pm_value "$_f" OFFERS_SENTIMENT_ENABLED); [ -n "$_sentiment" ] || _sentiment=true
  case "$_sentiment" in
    true|false) ;;
    *) echo "ERROR: OFFERS_SENTIMENT_ENABLED must be exactly 'true' or 'false' (got '$_sentiment')." >&2; _bad=1 ;;
  esac
  _sentiment_max=$(_pb_pm_value "$_f" OFFERS_SENTIMENT_MAX_PER_HOUR); [ -n "$_sentiment_max" ] || _sentiment_max=200
  if ! printf '%s' "$_sentiment_max" | grep -Eq '^[1-9][0-9]*$'; then
    echo "ERROR: OFFERS_SENTIMENT_MAX_PER_HOUR must be a positive whole number (got '$_sentiment_max')." >&2
    _bad=1
  fi

  # ---- the schedule ----
  _sched=$(_pb_pm_value "$_f" PLATFORM_MODEL_SCHEDULE_ENABLED)
  case "$_sched" in
    true|false) ;;
    '') if [ "$_backend" = self-hosted ]; then _sched=true; else _sched=false; fi ;;
    *) echo "ERROR: PLATFORM_MODEL_SCHEDULE_ENABLED must be exactly 'true', 'false' or empty (= the backend's default) (got '$_sched')." >&2
       return 1 ;;
  esac
  if [ "$_enabled" = false ] && [ "$_sched" = true ]; then
    echo "ERROR: PLATFORM_MODEL_SCHEDULE_ENABLED=true but the Platform model is disabled — there is no model to schedule." >&2
    return 1
  fi
  _tz="America/New_York"; _up="45 7 * * 1-5"; _down="0 17 * * 1-5"
  if [ "$_sched" = true ]; then
    _v=$(_pb_pm_value "$_f" PLATFORM_MODEL_SCHEDULE_TIMEZONE); [ -z "$_v" ] || _tz="$_v"
    _v=$(_pb_pm_value "$_f" PLATFORM_MODEL_SCHEDULE_UP);       [ -z "$_v" ] || _up=$(printf '%s' "$_v" | awk '{$1=$1; print}')
    _v=$(_pb_pm_value "$_f" PLATFORM_MODEL_SCHEDULE_DOWN);     [ -z "$_v" ] || _down=$(printf '%s' "$_v" | awk '{$1=$1; print}')
    case "$_tz" in
      */*|UTC) ;;
      *) echo "ERROR: PLATFORM_MODEL_SCHEDULE_TIMEZONE must be an IANA zone like 'America/New_York' or 'UTC', not '$_tz'. An abbreviation (EST/EDT) is a fixed offset, and Kubernetes rejects it." >&2
         _bad=1 ;;
    esac
    if ! read -r _upm _updow <<<"$(_pb_pm_window_cron "$_up")" || [ -z "$_upm" ]; then
      echo "ERROR: PLATFORM_MODEL_SCHEDULE_UP must be 'M H * * <days>' (e.g. '45 7 * * 1-5'), got '$_up'." >&2
      return 1
    fi
    if ! read -r _downm _downdow <<<"$(_pb_pm_window_cron "$_down")" || [ -z "$_downm" ]; then
      echo "ERROR: PLATFORM_MODEL_SCHEDULE_DOWN must be 'M H * * <days>' (e.g. '0 17 * * 1-5'), got '$_down'." >&2
      return 1
    fi
    if [ "$_updow" != "$_downdow" ]; then
      echo "ERROR: PLATFORM_MODEL_SCHEDULE_UP and PLATFORM_MODEL_SCHEDULE_DOWN must name the same days ('$_updow' vs '$_downdow')." >&2
      return 1
    fi
    if [ "$_downm" -le "$_upm" ]; then
      echo "ERROR: PLATFORM_MODEL_SCHEDULE_DOWN ('$_down') must be later in the day than PLATFORM_MODEL_SCHEDULE_UP ('$_up')." >&2
      return 1
    fi
    if [ "$_upm" -lt 30 ]; then
      echo "ERROR: PLATFORM_MODEL_SCHEDULE_UP must be 00:30 or later — the model is started 30 minutes before the window opens, on the same day." >&2
      return 1
    fi
    if [ "$_downm" -gt $((23 * 60 + 44)) ]; then
      echo "ERROR: PLATFORM_MODEL_SCHEDULE_DOWN must be 23:44 or earlier — the model is stopped 15 minutes after the window closes, on the same day." >&2
      return 1
    fi
  else
    _upm=$((7 * 60 + 45)); _downm=$((17 * 60)); _updow="1-5"
  fi
  [ "$_bad" = 0 ] || return 1

  # ---- self-hosted defaults (per target) ----
  if [ "$_backend" = self-hosted ]; then
    _url=$(_pb_pm_value "$_f" OPENAI_COMPATIBLE_BASE_URL); [ -n "$_url" ] || _url="http://platform-model:11434/v1"
    _ctx=$(_pb_pm_value "$_f" OPENAI_COMPATIBLE_CONTEXT_TOKENS); [ -n "$_ctx" ] || _ctx=16384
    _models=$(_pb_pm_value "$_f" OPENAI_COMPATIBLE_MODELS)
    case "$_target" in
      # eks: Qwen 2.5 32B on a 24GB GPU (k8s/platform-model.yaml has the sizing):
      # 600s covers a full-window prompt plus ~5k output tokens on an L4; the
      # stream's idle bound outlasts a silent delegated generation (+30s) and
      # stays under nginx's / the ALB's 900s.
      eks) [ -n "$_models" ] || _models="qwen2.5:32b-instruct-ctx16k|Qwen 2.5 32B Instruct"
           _timeout=600000; _sse=840000 ;;
      # ec2 / minikube / docker: Qwen 2.5 1.5B on the CPU, inside the code
      # defaults' timeouts.
      *)   [ -n "$_models" ] || _models="qwen2.5:1.5b-instruct-ctx16k|Qwen 2.5 1.5B Instruct"
           _timeout=""; _sse="" ;;
    esac
  fi

  PB_PLATFORM_MODEL_ENABLED="$_enabled"
  PB_PLATFORM_MODEL_BACKEND="$_backend"
  if [ "$_backend" = self-hosted ]; then PB_PLATFORM_MODEL_SELF_HOSTED=true; else PB_PLATFORM_MODEL_SELF_HOSTED=false; fi
  PB_AI_BEDROCK_PROFILES="$_list"
  PB_PLATFORM_MODEL_SCHEDULE_ENABLED="$_sched"
  if [ "$_sched" = true ]; then PB_PLATFORM_MODEL_SCHEDULE_SUSPEND=false; else PB_PLATFORM_MODEL_SCHEDULE_SUSPEND=true; fi
  PB_PLATFORM_MODEL_SCHEDULE_TIMEZONE="$_tz"
  _upm=$((_upm - 30)); _downm=$((_downm + 15))
  PB_PLATFORM_MODEL_SCALE_UP="$((_upm % 60)) $((_upm / 60)) * * $_updow"
  PB_PLATFORM_MODEL_SCALE_DOWN="$((_downm % 60)) $((_downm / 60)) * * $_updow"
  PB_PLATFORM_MODEL_MONTHLY_BUDGET_USD="$_budget"
  export PB_PLATFORM_MODEL_ENABLED PB_PLATFORM_MODEL_BACKEND PB_PLATFORM_MODEL_SELF_HOSTED PB_AI_BEDROCK_PROFILES \
    PB_PLATFORM_MODEL_SCHEDULE_ENABLED PB_PLATFORM_MODEL_SCHEDULE_SUSPEND PB_PLATFORM_MODEL_SCHEDULE_TIMEZONE \
    PB_PLATFORM_MODEL_SCALE_UP PB_PLATFORM_MODEL_SCALE_DOWN PB_PLATFORM_MODEL_MONTHLY_BUDGET_USD

  if [ -n "$_out" ]; then
    {
      echo "PLATFORM_MODEL_ENABLED=$_enabled"
      [ -z "$_backend" ] || echo "PLATFORM_MODEL_BACKEND=$_backend"
      [ "$_backend" != bedrock ] || echo "AI_BEDROCK_PROFILES=$_list"
      echo "PLATFORM_MODEL_SCHEDULE_ENABLED=$_sched"
      if [ "$_sched" = true ]; then
        echo "PLATFORM_MODEL_SCHEDULE_TIMEZONE=$_tz"
        echo "PLATFORM_MODEL_SCHEDULE_UP=$_up"
        echo "PLATFORM_MODEL_SCHEDULE_DOWN=$_down"
      fi
      if [ "$_backend" = self-hosted ]; then
        echo "OPENAI_COMPATIBLE_BASE_URL=$_url"
        echo "OPENAI_COMPATIBLE_MODELS=$_models"
        echo "OPENAI_COMPATIBLE_CONTEXT_TOKENS=$_ctx"
        _v=$(_pb_pm_value "$_f" OPENAI_COMPATIBLE_NAME); [ -z "$_v" ] || echo "OPENAI_COMPATIBLE_NAME=$_v"
        _v=$(_pb_pm_value "$_f" OPENAI_COMPATIBLE_API_KEY); [ -z "$_v" ] || echo "OPENAI_COMPATIBLE_API_KEY=$_v"
        # Raised for the 32B's speed on eks; everything else keeps the code defaults.
        [ -z "$_timeout" ] || echo "AI_REQUEST_TIMEOUT_MS=$_timeout"
        [ -z "$_sse" ] || echo "SSE_STREAM_TIMEOUT_MS=$_sse"
      fi
    } > "$_out" || return 1
  fi
  if [ "$_target" = docker ]; then _proxy="$PB_PLATFORM_MODEL_BEDROCK_PROXY_URL_DOCKER"; else _proxy="$PB_PLATFORM_MODEL_BEDROCK_PROXY_URL"; fi
  if [ -n "$_plugin_out" ]; then
    {
      if [ "$_target" = ec2 ] && [ "$_backend" = bedrock ]; then
        echo "PLATFORM_MODEL_BEDROCK_PROXY_URL=$_proxy"
      fi
    } > "$_plugin_out" || return 1
  fi
  if [ -n "$_message_out" ]; then
    {
      echo "OFFERS_SENTIMENT_ENABLED=$_sentiment"
      echo "OFFERS_SENTIMENT_MAX_PER_HOUR=$_sentiment_max"
      [ "$_backend" != bedrock ] || echo "PLATFORM_MODEL_BEDROCK_PROXY_URL=$_proxy"
    } > "$_message_out" || return 1
  fi
}

# pb_platform_model_lean_check <lean> — after pb_platform_model_env: refuse
# LEAN=1 with the self-hosted model (ec2). LEAN is sized for a t3.xlarge, and
# the model alone was half of the LEAN memory footprint.
pb_platform_model_lean_check() {
  if [ "${1:-0}" = 1 ] && [ "${PB_PLATFORM_MODEL_SELF_HOSTED:-false}" = true ]; then
    echo "ERROR: LEAN=1 with PLATFORM_MODEL_BACKEND=self-hosted — LEAN is sized without the self-hosted model." >&2
    echo "       Choose PLATFORM_MODEL_BACKEND=bedrock (or PLATFORM_MODEL_ENABLED=false), or run the full stack (LEAN=0)." >&2
    return 1
  fi
}

# pb_platform_model_summary — one line for the deploy log.
pb_platform_model_summary() {
  if [ "$PB_PLATFORM_MODEL_ENABLED" != true ]; then
    echo "  Platform model: DISABLED (AI uses each organization's own keys)"
    return 0
  fi
  case "$PB_PLATFORM_MODEL_BACKEND" in
    bedrock) echo "  Platform model: Amazon Bedrock ($PB_AI_BEDROCK_PROFILES)" ;;
    *)       echo "  Platform model: self-hosted" ;;
  esac
  if [ "$PB_PLATFORM_MODEL_SCHEDULE_ENABLED" = true ]; then
    echo "  Platform model schedule: on (CronJobs '$PB_PLATFORM_MODEL_SCALE_UP' / '$PB_PLATFORM_MODEL_SCALE_DOWN', $PB_PLATFORM_MODEL_SCHEDULE_TIMEZONE)"
  else
    echo "  Platform model schedule: off"
  fi
}
