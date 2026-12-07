const MacOSLocalNetworkPermissionHint =
  'Allow Desktop Plus in System Settings → Privacy & Security → Local Network, then try again.'

/**
 * Text for a missing SSH repository on macOS, where the system can block the
 * app from reaching a LAN host without showing a useful SSH error.
 */
export function macOSLocalNetworkPermissionDetail(): string | null {
  if (process.platform !== 'darwin') {
    return null
  }

  return `macOS requires local network access for this connection. ${MacOSLocalNetworkPermissionHint}`
}

export function sshFailureMessage(
  stderr: string,
  exitCode: number,
  platform: NodeJS.Platform = process.platform
): string {
  const text = stderr.trim()
  if (/Could not resolve hostname/i.test(text)) {
    return 'Could not resolve the host. Check the hostname and your network connection.'
  }
  if (/Connection refused/i.test(text)) {
    return 'The host refused the connection. Check the address and port.'
  }
  if (/Connection timed out|Operation timed out/i.test(text)) {
    return 'Timed out connecting to the host.'
  }
  if (/Permission denied|Authentication failed/i.test(text)) {
    return 'SSH authentication failed. Check the user, identity file, and that ssh-agent has the right key.'
  }
  if (/Host key verification failed/i.test(text)) {
    return 'Host key verification failed. The server key was rejected or does not match known_hosts.'
  }
  if (/not a git repository/i.test(text)) {
    return 'This directory does not appear to be a Git repository.'
  }
  if (/dubious ownership/i.test(text)) {
    return 'Git on the remote host rejected this repository because of dubious ownership.'
  }
  if (/No route to host/i.test(text) && platform === 'darwin') {
    return `${tail(
      text,
      exitCode
    )}\n\nmacOS is blocking Desktop Plus from reaching this device on the local network. ${MacOSLocalNetworkPermissionHint}`
  }

  return tail(text, exitCode)
}

function tail(text: string, exitCode: number): string {
  if (text.length > 0) {
    return text.split('\n').slice(-8).join('\n')
  }

  return `SSH exited with code ${exitCode}.`
}
