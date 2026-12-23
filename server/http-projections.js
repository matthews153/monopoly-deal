export function projectActionResponse(result, playerId) {
  return {
    version: result.version,
    publicState: result.publicState,
    privateState: result.privateStates[playerId],
  };
}
