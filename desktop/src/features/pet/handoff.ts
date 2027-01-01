type Scope = { workspace: string; demo: boolean }
export type PetIntakeTicket = Readonly<Scope>

export type PetIntakeRequest = {
  claim: () => boolean
  current: () => boolean
  finish: () => void
}

/** A single in-memory request from an open Pet to the existing Home composer. */
export function createPetIntakeHandoff() {
  let slot: { ticket: PetIntakeTicket; claimed: boolean } | undefined
  return {
    issue(scope: Scope): PetIntakeTicket | undefined {
      if (slot) return
      const ticket = Object.freeze({ ...scope })
      slot = { ticket, claimed: false }
      return ticket
    },
    pending(ticket: PetIntakeTicket) {
      return slot?.ticket === ticket && !slot.claimed
    },
    claim(ticket: PetIntakeTicket, scope: Scope) {
      if (slot?.ticket !== ticket || slot.claimed) return false
      if (ticket.workspace !== scope.workspace || ticket.demo !== scope.demo) {
        slot = undefined
        return false
      }
      slot.claimed = true
      return true
    },
    current(ticket: PetIntakeTicket) {
      return slot?.ticket === ticket && slot.claimed
    },
    finish(ticket: PetIntakeTicket) {
      if (slot?.ticket === ticket) slot = undefined
    },
    cancelPending() {
      if (!slot?.claimed) slot = undefined
    },
    invalidate() {
      slot = undefined
    },
  }
}

export function intakeDialogOpen() {
  return !!document.querySelector('dialog[open],.sa-cal-overlay,[aria-modal=true]:not(dialog)')
}
