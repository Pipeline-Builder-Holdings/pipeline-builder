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
#   ASK_AGENT_SCHEDULE_ENABLED         true | false | empty (= false): Ask's OWN window,
#                                      beside the Platform model's. `true` is refused
#                                      while Ask is off (ASK_AGENT_ENABLED=false) or the
#                                      Platform model is disabled: Ask answers only with
#                                      the Platform model, so it could never answer.
#   ASK_AGENT_SCHEDULE_TIMEZONE / _UP / _DOWN
#                                      the same rules as PLATFORM_MODEL_SCHEDULE_*: UP and
#                                      DOWN required while it is on, TIMEZONE defaults to
#                                      America/New_York. ask-agent only.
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
# plugin on ec2. On the Kubernetes targets it is ask-agent's address exactly as
# nginx reaches it (pb_nginx_config): ASK_AGENT_SERVICE_HOST (default the
# Service DNS in PB_NAMESPACE) and ASK_AGENT_SERVICE_PORT (default 3000), read
# from the .env (_pb_pm_proxy_url). On docker it is the compose service name and
# port, which the compose file fixes.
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

# _pb_pm_proxy_url <env_file> <target> — the Bedrock proxy URL for <target>, or
# return 1 (with the reason on stderr) for an ASK_AGENT_SERVICE_HOST that is not
# a bare hostname or an ASK_AGENT_SERVICE_PORT that is not a port: both are
# written into a URL other pods call, as nginx writes them into its config.
_pb_pm_proxy_url() {
  local _host _port
  if [ "$2" = docker ]; then printf '%s' "$PB_PLATFORM_MODEL_BEDROCK_PROXY_URL_DOCKER"; return 0; fi
  _host=$(_pb_pm_value "$1" ASK_AGENT_SERVICE_HOST); [ -n "$_host" ] || _host="ask-agent.${PB_NAMESPACE:-pipeline-builder}.svc.cluster.local"
  _port=$(_pb_pm_value "$1" ASK_AGENT_SERVICE_PORT); [ -n "$_port" ] || _port=3000
  case "$_host" in
    ''|*[!a-zA-Z0-9.-]*) echo "ERROR: ASK_AGENT_SERVICE_HOST='$_host' is not a bare hostname" >&2; return 1 ;;
  esac
  case "$_port" in
    ''|*[!0-9]*) echo "ERROR: ASK_AGENT_SERVICE_PORT='$_port' is not a port number" >&2; return 1 ;;
  esac
  if [ "$_port" -lt 1 ] || [ "$_port" -gt 65535 ]; then
    echo "ERROR: ASK_AGENT_SERVICE_PORT='$_port' is outside 1-65535" >&2; return 1
  fi
  printf 'http://%s:%s/internal/bedrock' "$_host" "$_port"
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

# _pb_pm_window <PREFIX> <tz> <up> <down> <up_example> <down_example> — the
# rules every weekly window follows (the Platform model's and Ask's): an IANA
# zone, `M H * * <days>` crons naming the same days, DOWN later in the day than
# UP. Each problem goes to stderr, named by <PREFIX>_TIMEZONE / _UP / _DOWN;
# returns 1 if there was one.
_pb_pm_window() {
  local _p="$1" _tz="$2" _up="$3" _down="$4" _rc=0 _upm _updow _downm _downdow
  case "$_tz" in
    */*|UTC) ;;
    *) echo "ERROR: ${_p}_TIMEZONE must be an IANA zone like 'America/New_York' or 'UTC', not '$_tz'. An abbreviation (EST/EDT) is a fixed offset that ignores daylight saving." >&2
       _rc=1 ;;
  esac
  if ! read -r _upm _updow <<<"$(_pb_pm_window_cron "$_up")" || [ -z "$_upm" ]; then
    echo "ERROR: ${_p}_UP must be 'M H * * <days>' (e.g. '$5'), got '$_up'." >&2
    return 1
  fi
  if ! read -r _downm _downdow <<<"$(_pb_pm_window_cron "$_down")" || [ -z "$_downm" ]; then
    echo "ERROR: ${_p}_DOWN must be 'M H * * <days>' (e.g. '$6'), got '$_down'." >&2
    return 1
  fi
  if [ "$_updow" != "$_downdow" ]; then
    echo "ERROR: ${_p}_UP and ${_p}_DOWN must name the same days ('$_updow' vs '$_downdow')." >&2
    return 1
  fi
  if [ "$_downm" -le "$_upm" ]; then
    echo "ERROR: ${_p}_DOWN ('$_down') must be later in the day than ${_p}_UP ('$_up')." >&2
    return 1
  fi
  return "$_rc"
}

# pb_platform_model_env <env_file> <eks|ec2|minikube|docker> [out_file] [plugin_out_file] [message_out_file] [ask_out_file]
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
# never holds AWS credentials. ask_out_file is ask-agent's OWN env (always
# written): ASK_AGENT_SCHEDULE_ENABLED and, while it is on,
# ASK_AGENT_SCHEDULE_TIMEZONE / _UP / _DOWN. Reads the .env file ITSELF, never the shell: a
# stale exported value must not decide.
pb_platform_model_env() {
  local _f="$1" _target="$2" _out="${3:-}" _plugin_out="${4:-}" _message_out="${5:-}" _ask_out="${6:-}" _bad=0 _k _v
  local _proxy _sentiment _sentiment_max
  local _enabled _profiles _p _list _sched _tz _up _down _budget _region _missing
  local _ask _ask_tz _ask_up _ask_down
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
    # Locally nothing but the .env keys can sign a Bedrock call (on eks that is
    # Pod Identity, on ec2 the ask-agent and pipeline workload roles): ask-agent (the Bedrock proxy),
    # pipeline and plugin all sign with them. A fresh .env ships the Platform
    # model on and the keys empty, so this is the first thing a new laptop
    # meets: ONE message naming everything it needs and the way out.
    _missing=""
    case "$_target" in
      minikube|docker)
        for _k in AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY; do
          [ -n "$(_pb_pm_value "$_f" "$_k")" ] || _missing="${_missing:+$_missing, }$_k"
        done
        [ -n "$_region" ] || _missing="${_missing:+$_missing, }AWS_REGION" ;;
    esac
    if [ -n "$_missing" ]; then
      echo "ERROR: the Platform model (PLATFORM_MODEL_ENABLED=true) calls Amazon Bedrock on $_target with the AWS credentials in $_f, and these are not set: $_missing. Set AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_REGION (an IAM identity allowed bedrock:InvokeModel* on the inference profiles), or set PLATFORM_MODEL_ENABLED=false to run without the Platform model. Then re-run setup.sh." >&2
      _bad=1
    elif [ -z "$_region" ]; then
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
  # While on, UP and DOWN are required (there is no default window). TIMEZONE
  # defaults to America/New_York, exactly as ai-core reads it.
  _tz=""; _up=""; _down=""
  if [ "$_sched" = true ]; then
    _tz=$(_pb_pm_value "$_f" PLATFORM_MODEL_SCHEDULE_TIMEZONE); [ -n "$_tz" ] || _tz="America/New_York"
    _up=$(_pb_pm_value "$_f" PLATFORM_MODEL_SCHEDULE_UP | awk '{$1=$1; print}')
    _down=$(_pb_pm_value "$_f" PLATFORM_MODEL_SCHEDULE_DOWN | awk '{$1=$1; print}')
    if [ -z "$_up" ] || [ -z "$_down" ]; then
      for _k in PLATFORM_MODEL_SCHEDULE_UP PLATFORM_MODEL_SCHEDULE_DOWN; do
        [ -n "$(_pb_pm_value "$_f" "$_k")" ] || echo "ERROR: $_k is required while PLATFORM_MODEL_SCHEDULE_ENABLED=true (see the commented example in .env.example: '45 7 * * 1-5', '0 17 * * 1-5')." >&2
      done
      return 1
    fi
    _pb_pm_window PLATFORM_MODEL_SCHEDULE "$_tz" "$_up" "$_down" '45 7 * * 1-5' '0 17 * * 1-5' || return 1
  fi

  # ---- Ask's own schedule (ask-agent only) ----
  # A window of its own, beside the Platform model's (help topics stay available
  # outside it). Ask answers only with the Platform model, so the schedule is
  # refused while Ask can never answer — ASK_AGENT_ENABLED=false, or the Platform
  # model disabled — exactly as PLATFORM_MODEL_SCHEDULE_ENABLED=true is refused
  # with the model disabled, and as ask-agent's own start-up refuses it.
  _ask=$(_pb_pm_value "$_f" ASK_AGENT_SCHEDULE_ENABLED)
  case "$_ask" in
    true|false) ;;
    '') _ask=false ;;
    *) echo "ERROR: ASK_AGENT_SCHEDULE_ENABLED must be exactly 'true', 'false' or empty (= false) (got '$_ask')." >&2
       return 1 ;;
  esac
  if [ "$_ask" = true ] && [ "$(_pb_pm_value "$_f" ASK_AGENT_ENABLED)" = false ]; then
    echo "ERROR: ASK_AGENT_SCHEDULE_ENABLED=true but Ask is turned off (ASK_AGENT_ENABLED=false) — there is no assistant to schedule." >&2
    return 1
  fi
  if [ "$_ask" = true ] && [ "$_enabled" = false ]; then
    echo "ERROR: ASK_AGENT_SCHEDULE_ENABLED=true but the Platform model is disabled (PLATFORM_MODEL_ENABLED=false) — Ask answers only with the Platform model, so it could never answer." >&2
    return 1
  fi
  # While on, UP and DOWN are required; TIMEZONE defaults to America/New_York,
  # exactly as ai-core reads it (the same as the Platform model's schedule).
  _ask_tz=""; _ask_up=""; _ask_down=""
  if [ "$_ask" = true ]; then
    _ask_tz=$(_pb_pm_value "$_f" ASK_AGENT_SCHEDULE_TIMEZONE); [ -n "$_ask_tz" ] || _ask_tz="America/New_York"
    _ask_up=$(_pb_pm_value "$_f" ASK_AGENT_SCHEDULE_UP | awk '{$1=$1; print}')
    _ask_down=$(_pb_pm_value "$_f" ASK_AGENT_SCHEDULE_DOWN | awk '{$1=$1; print}')
    if [ -z "$_ask_up" ] || [ -z "$_ask_down" ]; then
      for _k in ASK_AGENT_SCHEDULE_UP ASK_AGENT_SCHEDULE_DOWN; do
        [ -n "$(_pb_pm_value "$_f" "$_k")" ] || echo "ERROR: $_k is required while ASK_AGENT_SCHEDULE_ENABLED=true (see the commented example in .env.example: '0 8 * * 3,5', '0 17 * * 3,5')." >&2
      done
      _bad=1
    else
      _pb_pm_window ASK_AGENT_SCHEDULE "$_ask_tz" "$_ask_up" "$_ask_down" '0 8 * * 3,5' '0 17 * * 3,5' || _bad=1
    fi
  fi
  # ---- ask-agent's address (the Bedrock proxy) ----
  if [ "$_enabled" = true ]; then
    _proxy=$(_pb_pm_proxy_url "$_f" "$_target") || _bad=1
  fi
  [ "$_bad" = 0 ] || return 1

  PB_PLATFORM_MODEL_ENABLED="$_enabled"
  PB_AI_BEDROCK_PROFILES="$_list"
  PB_PLATFORM_MODEL_SCHEDULE_ENABLED="$_sched"
  PB_PLATFORM_MODEL_MONTHLY_BUDGET_USD="$_budget"
  export PB_PLATFORM_MODEL_ENABLED PB_AI_BEDROCK_PROFILES PB_PLATFORM_MODEL_SCHEDULE_ENABLED PB_PLATFORM_MODEL_MONTHLY_BUDGET_USD
  PB_ASK_AGENT_SCHEDULE_ENABLED="$_ask"
  export PB_ASK_AGENT_SCHEDULE_ENABLED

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
  if [ -n "$_ask_out" ]; then
    {
      echo "ASK_AGENT_SCHEDULE_ENABLED=$_ask"
      if [ "$_ask" = true ]; then
        echo "ASK_AGENT_SCHEDULE_TIMEZONE=$_ask_tz"
        echo "ASK_AGENT_SCHEDULE_UP=$_ask_up"
        echo "ASK_AGENT_SCHEDULE_DOWN=$_ask_down"
      fi
    } > "$_ask_out" || return 1
  fi
}

# pb_platform_model_summary — one line for the deploy log.
pb_platform_model_summary() {
  if [ "$PB_PLATFORM_MODEL_ENABLED" != true ]; then
    echo "  Platform model: DISABLED (AI uses each organization's own keys)"
  else
    echo "  Platform model: Amazon Bedrock ($PB_AI_BEDROCK_PROFILES)"
    if [ "$PB_PLATFORM_MODEL_SCHEDULE_ENABLED" = true ]; then
      echo "  Platform model schedule: on (the services refuse new requests outside the window)"
    else
      echo "  Platform model schedule: off (available 24/7)"
    fi
  fi
  if [ "${PB_ASK_AGENT_SCHEDULE_ENABLED:-false}" = true ]; then
    echo "  Ask schedule: on (ask-agent offers help topics only outside its window)"
  else
    echo "  Ask schedule: off (available 24/7)"
  fi
}
