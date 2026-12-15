#!/usr/bin/env bash
# =============================================================================
# The Platform model — the deployment's ONE model, on Amazon Bedrock, read,
# validated and resolved in ONE place for every target.
# =============================================================================
# SOURCED, not run (k8s-resources.sh and gen-env-secrets.sh source it; the
# contract suite drives it directly). Functions only; bash 3.2 portable.
#
# Settings (.env):
#   PLATFORM_MODEL_ENABLED             true | false, exactly. Required. true = Amazon Bedrock.
#   AI_BEDROCK_PROFILES                inference profile ids. Empty = Haiku 5.5 +
#                                      Sonnet 5.5 in AWS_REGION's geography; `global.` refused.
#                                      The first entry is the default model.
#   PLATFORM_MODEL_SCHEDULE_ENABLED    true | false | empty (= false)
#   PLATFORM_MODEL_SCHEDULE_TIMEZONE / _UP / _DOWN
#                                      IANA zone / `M H * * <dow>` crons, same dow,
#                                      DOWN later than UP. Ignored when the schedule is off.
#   PLATFORM_MODEL_MONTHLY_BUDGET_USD  AWS Budget on Bedrock spend.
#   OFFERS_SENTIMENT_ENABLED           true | false (default true): message's offers
#                                      sentiment, which runs on the Platform model.
#   OFFERS_SENTIMENT_MAX_PER_HOUR      positive whole number (default 200).
#
# These are kept OUT of the shared app-env (pb_split_app_env drops them) and
# reach ONLY pipeline, plugin, ask-agent and message, through the env files this
# writes: reporting has no Bedrock role.
#
# The schedule is resolved HERE, once, and enforced by the services, which
# refuse new Platform-model requests outside the window. Nothing is scaled: the
# window may span the whole day.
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
# Bedrock with the deployment's own AWS identity. Refused whenever set, so the deploy fails first.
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
# Validate the settings; on success export PB_PLATFORM_MODEL_{ENABLED,
# SCHEDULE_ENABLED,MONTHLY_BUDGET_USD} and PB_AI_BEDROCK_PROFILES, and write the
# four services' shared env (KEY=VALUE, unquoted) to out_file when given, and
# plugin's OWN extra env to plugin_out_file (always written, possibly empty):
# on ec2 with the Platform model on, PLATFORM_MODEL_BEDROCK_PROXY_URL — plugin
# has no IMDS there (it shares a network namespace with buildkitd running tenant
# `RUN` steps), so its Bedrock calls go through ask-agent's authenticated proxy.
# message_out_file is message's OWN env (always written): OFFERS_SENTIMENT_ENABLED
# and OFFERS_SENTIMENT_MAX_PER_HOUR (offers sentiment runs on the Platform model)
# and, with the Platform model on, on EVERY target, the proxy URL — message
# never holds AWS credentials. Reads the .env file ITSELF, never the shell: a
# stale exported value must not decide.
pb_platform_model_env() {
  local _f="$1" _target="$2" _out="${3:-}" _plugin_out="${4:-}" _message_out="${5:-}" _bad=0 _k _v
  local _proxy _sentiment _sentiment_max
  local _enabled _profiles _p _list _sched _tz _up _down _upm _downm _updow _downdow _budget _region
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

  for _k in $PB_PLATFORM_MODEL_CLOUD_KEYS; do
    if [ -n "$(_pb_pm_value "$_f" "$_k")" ]; then
      echo "ERROR: $_k is set in $_f — the services never use an env cloud key. An organization's own key goes in Settings > AI Providers (or the request); the deployment's own model is PLATFORM_MODEL_ENABLED (Amazon Bedrock)." >&2
      _bad=1
    fi
  done

  # ---- opt-in mismatches ----
  _profiles=$(_pb_pm_value "$_f" AI_BEDROCK_PROFILES)
  if [ -n "$_profiles" ] && [ "$_enabled" != true ]; then
    echo "ERROR: AI_BEDROCK_PROFILES is set but the Platform model is disabled (PLATFORM_MODEL_ENABLED=$_enabled). Remove it, or set PLATFORM_MODEL_ENABLED=true." >&2
    _bad=1
  fi
  _budget=$(_pb_pm_value "$_f" PLATFORM_MODEL_MONTHLY_BUDGET_USD)
  if [ -n "$_budget" ]; then
    if [ "$_enabled" != true ]; then
      echo "ERROR: PLATFORM_MODEL_MONTHLY_BUDGET_USD is an AWS Budget on Bedrock spend, but the Platform model is disabled. Remove it." >&2
      _bad=1
    elif ! printf '%s' "$_budget" | grep -Eq '^[0-9]+(\.[0-9]{1,2})?$' || ! awk -v b="$_budget" 'BEGIN { exit !(b + 0 > 0) }'; then
      echo "ERROR: PLATFORM_MODEL_MONTHLY_BUDGET_USD must be a positive number of US dollars, e.g. 150 (got '$_budget')." >&2
      _bad=1
    fi
  fi

  # ---- Bedrock profiles ----
  _list=""
  if [ "$_enabled" = true ]; then
    _region=$(_pb_pm_value "$_f" AWS_REGION)
    [ -n "$_region" ] || _region=$(_pb_pm_value "$_f" AWS_DEFAULT_REGION)
    if [ -z "$_region" ]; then
      echo "ERROR: PLATFORM_MODEL_ENABLED=true but .env has no AWS_REGION — the region the services call Bedrock in." >&2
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
  if [ "$_enabled" = true ]; then
    case "$_target" in
      minikube|docker)
        for _k in AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY; do
          if [ -z "$(_pb_pm_value "$_f" "$_k")" ]; then
            echo "ERROR: PLATFORM_MODEL_ENABLED=true on $_target needs $_k in $_f — ask-agent (the Bedrock proxy), pipeline and plugin sign Bedrock calls with the .env AWS keys here." >&2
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
    '') _sched=false ;;
    *) echo "ERROR: PLATFORM_MODEL_SCHEDULE_ENABLED must be exactly 'true', 'false' or empty (= false) (got '$_sched')." >&2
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
      *) echo "ERROR: PLATFORM_MODEL_SCHEDULE_TIMEZONE must be an IANA zone like 'America/New_York' or 'UTC', not '$_tz'. An abbreviation (EST/EDT) is a fixed offset that ignores daylight saving." >&2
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
  fi
  [ "$_bad" = 0 ] || return 1

  PB_PLATFORM_MODEL_ENABLED="$_enabled"
  PB_AI_BEDROCK_PROFILES="$_list"
  PB_PLATFORM_MODEL_SCHEDULE_ENABLED="$_sched"
  PB_PLATFORM_MODEL_MONTHLY_BUDGET_USD="$_budget"
  export PB_PLATFORM_MODEL_ENABLED PB_AI_BEDROCK_PROFILES PB_PLATFORM_MODEL_SCHEDULE_ENABLED PB_PLATFORM_MODEL_MONTHLY_BUDGET_USD

  if [ -n "$_out" ]; then
    {
      echo "PLATFORM_MODEL_ENABLED=$_enabled"
      [ "$_enabled" != true ] || echo "AI_BEDROCK_PROFILES=$_list"
      echo "PLATFORM_MODEL_SCHEDULE_ENABLED=$_sched"
      if [ "$_sched" = true ]; then
        echo "PLATFORM_MODEL_SCHEDULE_TIMEZONE=$_tz"
        echo "PLATFORM_MODEL_SCHEDULE_UP=$_up"
        echo "PLATFORM_MODEL_SCHEDULE_DOWN=$_down"
      fi
    } > "$_out" || return 1
  fi
  if [ "$_target" = docker ]; then _proxy="$PB_PLATFORM_MODEL_BEDROCK_PROXY_URL_DOCKER"; else _proxy="$PB_PLATFORM_MODEL_BEDROCK_PROXY_URL"; fi
  if [ -n "$_plugin_out" ]; then
    {
      if [ "$_target" = ec2 ] && [ "$_enabled" = true ]; then
        echo "PLATFORM_MODEL_BEDROCK_PROXY_URL=$_proxy"
      fi
    } > "$_plugin_out" || return 1
  fi
  if [ -n "$_message_out" ]; then
    {
      echo "OFFERS_SENTIMENT_ENABLED=$_sentiment"
      echo "OFFERS_SENTIMENT_MAX_PER_HOUR=$_sentiment_max"
      [ "$_enabled" != true ] || echo "PLATFORM_MODEL_BEDROCK_PROXY_URL=$_proxy"
    } > "$_message_out" || return 1
  fi
}

# pb_platform_model_summary — one line for the deploy log.
pb_platform_model_summary() {
  if [ "$PB_PLATFORM_MODEL_ENABLED" != true ]; then
    echo "  Platform model: DISABLED (AI uses each organization's own keys)"
    return 0
  fi
  echo "  Platform model: Amazon Bedrock ($PB_AI_BEDROCK_PROFILES)"
  if [ "$PB_PLATFORM_MODEL_SCHEDULE_ENABLED" = true ]; then
    echo "  Platform model schedule: on (the services refuse new requests outside the window)"
  else
    echo "  Platform model schedule: off"
  fi
}
