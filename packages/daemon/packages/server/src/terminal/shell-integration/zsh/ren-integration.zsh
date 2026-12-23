if [[ -n "${_REN_DAEMON_ZSH_INTEGRATION_LOADED-}" ]]; then
  return
fi
typeset -g _REN_DAEMON_ZSH_INTEGRATION_LOADED=1

autoload -Uz add-zsh-hook

typeset -g _REN_DAEMON_ZSH_COMMAND_ACTIVE=0

function _ren_osc633() {
  printf '\e]633;%s\a' "$1"
}

function _ren_precmd() {
  local command_status=$?
  if [[ "$_REN_DAEMON_ZSH_COMMAND_ACTIVE" == "1" ]]; then
    _ren_osc633 "D;${command_status}"
    _REN_DAEMON_ZSH_COMMAND_ACTIVE=0
  fi
  printf '\e]2;%s\a' "${PWD/#$HOME/~}"
  _ren_osc633 "A"
}

function _ren_preexec() {
  _REN_DAEMON_ZSH_COMMAND_ACTIVE=1
  _ren_osc633 "B"
  _ren_osc633 "C"
  printf '\e]2;%s\a' "$1"
}

add-zsh-hook precmd _ren_precmd
add-zsh-hook preexec _ren_preexec
