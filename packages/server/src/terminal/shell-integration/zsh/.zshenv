typeset -g OPENKALS_SHELL_INTEGRATION_DIR="${${(%):-%N}:A:h}"

if [[ -n "${OPENKALS_ZSH_ZDOTDIR-}" ]]; then
  export ZDOTDIR="${OPENKALS_ZSH_ZDOTDIR}"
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

source "${OPENKALS_SHELL_INTEGRATION_DIR}/openkals-integration.zsh"
