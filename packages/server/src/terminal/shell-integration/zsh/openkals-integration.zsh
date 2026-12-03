if [[ -n "${_OPENKALS_ZSH_INTEGRATION_LOADED-}" ]]; then
  return
fi
typeset -g _OPENKALS_ZSH_INTEGRATION_LOADED=1

autoload -Uz add-zsh-hook

typeset -g _OPENKALS_ZSH_COMMAND_ACTIVE=0

function _openkals_osc633() {
  printf '\e]633;%s\a' "$1"
}

function _openkals_precmd() {
  local command_status=$?
  if [[ "$_OPENKALS_ZSH_COMMAND_ACTIVE" == "1" ]]; then
    _openkals_osc633 "D;${command_status}"
    _OPENKALS_ZSH_COMMAND_ACTIVE=0
  fi
  printf '\e]2;%s\a' "${PWD/#$HOME/~}"
  _openkals_osc633 "A"
}

function _openkals_preexec() {
  _OPENKALS_ZSH_COMMAND_ACTIVE=1
  _openkals_osc633 "B"
  _openkals_osc633 "C"
  printf '\e]2;%s\a' "$1"
}

add-zsh-hook precmd _openkals_precmd
add-zsh-hook preexec _openkals_preexec
