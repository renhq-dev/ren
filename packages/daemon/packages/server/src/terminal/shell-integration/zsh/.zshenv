typeset -g REN_DAEMON_SHELL_INTEGRATION_DIR="${${(%):-%N}:A:h}"

if [[ -n "${REN_DAEMON_ZSH_ZDOTDIR-}" ]]; then
  export ZDOTDIR="${REN_DAEMON_ZSH_ZDOTDIR}"
else
  unset ZDOTDIR
fi

if [[ -n "${ZDOTDIR-}" ]]; then
  if [[ -f "${ZDOTDIR}/.zshenv" ]]; then
    source "${ZDOTDIR}/.zshenv"
  fi
elif [[ -f "${HOME}/.zshenv" ]]; then
  source "${HOME}/.zshenv"
fi

source "${REN_DAEMON_SHELL_INTEGRATION_DIR}/ren-integration.zsh"
