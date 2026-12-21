Desktop Plus v4.0.2-beta1

Upstream:
- [GitHub Desktop 4.0.1 release notes](https://github.com/desktop/desktop/releases/tag/release-4.0.1)
- [GitHub Desktop 4.0.2-beta1 release notes](https://github.com/desktop/desktop/releases/tag/release-4.0.2-beta1)

## Changes and improvements:

- Connect to an SSH host and add a Git repository that lives on that machine. Desktop lists Host aliases from `~/.ssh/config` and its `Include` files. Pick an alias, or type the destination yourself (`user@host`, or only a Host alias). Add a port or identity file only when you need them. The saved connection stores the resolved user, host, port, and key. The system OpenSSH client still uses your keys, agent, and `known_hosts`.

- The repository list marks the repository with an SSH badge. Status, diff, commit, checkout, creating a branch, push, and pull run Git on that host. In-progress merges, rebases, and cherry-picks are read from the remote repository. SSH remote repositories are grouped under their own sidebar heading.

- Open the remote repository in your terminal. Ignore files and edit `.gitignore` on the host. A symbolic link is not followed.

- [#343] You can now use the arrow keys to navigate the file tree. Use the Left and Right arrow keys to collapse and expand folders.

- [#345] When multiple consecutive commits are selected in the history tab, the header now displays the size of the combined changes (+/- lines added/removed).

- [#336] You can now customize the repository icon and color in the repository list. This allows you to quickly find your repositories by making them visually distinct.  
  Go to "File > Repository options... > Appearance" to set the alias, icon and color.  
  Alternatively, simply right-click the repository in the list and select "Create alias" / "Change alias".

## Fixes:

- The SSH destination is separated with `--`, so a user name that starts with `-` cannot be parsed as an extra ssh option.
- Conflict-resolution diffs for SSH repositories run on this machine. The comparison uses the local temporary files and does not inherit `core.autocrlf` from the directory Desktop was launched from.
- [#348] Fixed duplicate entries in the context menu when the configured external editor is "Use system default program".

## Known limitations:

- Reveal in Finder or Explorer and external editors stay unavailable for SSH repositories. They need a local working copy.
- Push and pull use the credentials configured on the remote machine.
- Warp, Hyper, Tabby, Black Box, and COSMIC Terminal cannot be given the SSH command. Choose another shell in Options.

## Installers:

Builds from this fork are for macOS arm64 and Windows x64.
