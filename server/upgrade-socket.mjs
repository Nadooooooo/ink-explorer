// Node removes its own error handler from a socket once it emits 'upgrade'.
// A visitor who resets the connection while the upstream answers would then
// raise an unhandled 'error' event and stop the whole process.
export function guardUpgradeSocket(socket) {
  socket.on('error', () => socket.destroy());
  return socket;
}
