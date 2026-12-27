// Only these stages have a live roster. The LCU session can still contain ten
// players on the scoreboard and while switching back to the lobby.
export function isLivePhase(phase?: string | null) {
  return (
    phase === 'ChampSelect' ||
    phase === 'GameStart' ||
    phase === 'InProgress' ||
    phase === 'Reconnect'
  )
}

export function isSettlementPhase(phase?: string | null) {
  return phase === 'WaitingForStats' || phase === 'PreEndOfGame' || phase === 'EndOfGame'
}
