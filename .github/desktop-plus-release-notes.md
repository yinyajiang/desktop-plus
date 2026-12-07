Desktop Plus v3.7.2-beta1

Upstream:
- [GitHub Desktop 3.7.1-beta2 release notes](https://github.com/desktop/desktop/releases/tag/release-3.7.1-beta2)
- [GitHub Desktop 3.7.2-beta1 release notes](https://github.com/desktop/desktop/releases/tag/release-3.7.2-beta1)

## Changes and improvements:

- Connect to an SSH host and add a Git repository that lives on that machine. Desktop lists Host aliases from `~/.ssh/config` and its `Include` files. Pick an alias, or type the destination yourself (`user@host`, or only a Host alias). Add a port or identity file only when you need them. The saved connection stores the resolved user, host, port, and key. The system OpenSSH client still uses your keys, agent, and `known_hosts`.

- The repository list marks the repository with an SSH badge. Status, diff, commit, checkout, creating a branch, push, and pull run Git on that host. In-progress merges, rebases, and cherry-picks are read from the remote repository. SSH remote repositories are grouped under their own sidebar heading.

- Open the remote repository in your terminal. Ignore files and edit `.gitignore` on the host. A symbolic link is not followed.

- [#336] You can now customize the repository icon and color in the repository list. This allows you to quickly find your repositories by making them visually distinct.  
  Go to "File > Repository options... > Appearance" to set the alias, icon and color.  
  Alternatively, simply right-click the repository in the list and select "Create alias" / "Change alias".

- [#330] The commit graph view now uses the same font size as the plain list. Thanks @3vorp!

- [#331] Merge commits in the commit graph view now use the same muted italic style as in the plain list.

- [#332] In the commit graph view, the branch/tag names now have a more consistent style and have been moved to the right of the commit message.

## Fixes:

- The SSH destination is separated with `--`, so a user name that starts with `-` cannot be parsed as an extra ssh option.
- Conflict-resolution diffs for SSH repositories run on this machine. The comparison uses the local temporary files and does not inherit `core.autocrlf` from the directory Desktop was launched from.
- [#335] Restored a missing tooltip when hovering over a commit date.

## Known limitations:

- Reveal in Finder or Explorer and external editors stay unavailable for SSH repositories. They need a local working copy.
- Push and pull use the credentials configured on the remote machine.
- Warp, Hyper, Tabby, Black Box, and COSMIC Terminal cannot be given the SSH command. Choose another shell in Options.

## Installers:

Builds from this fork are for macOS arm64 and Windows x64.
