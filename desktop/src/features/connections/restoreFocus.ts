export function restoreFocus(target: HTMLElement | null, fallback: HTMLElement | null) {
  if (target?.isConnected && !target.matches(':disabled') && !target.closest('[inert]')) target.focus()
  else if (fallback?.isConnected) fallback.focus()
}
