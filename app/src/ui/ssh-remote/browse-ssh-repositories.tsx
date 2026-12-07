import * as React from 'react'
import { posix } from 'path'
import classNames from 'classnames'

import { Dispatcher } from '../dispatcher'
import { Button } from '../lib/button'
import { Checkbox, CheckboxValue } from '../lib/checkbox'
import { TextBox } from '../lib/text-box'
import { Row } from '../lib/row'
import { Dialog, DialogContent, DialogError, DialogFooter } from '../dialog'
import { OkCancelButtonGroup } from '../dialog/ok-cancel-button-group'
import { Octicon } from '../octicons'
import * as octicons from '../octicons/octicons.generated'
import { FoldoutType } from '../../lib/app-state'
import { PopupType } from '../../models/popup'
import {
  ISshRemoteLocation,
  formatSshRemoteLocation,
} from '../../lib/ssh/ssh-remote-location'
import {
  IRemoteDirectoryEntry,
  expandRemotePath,
  listRemoteDirectoryEntries,
  probeSshRepository,
} from '../../lib/ssh/ssh-remote-git'

interface IRemoteEntryRowProps {
  readonly entry: IRemoteDirectoryEntry
  readonly fullPath: string
  readonly selected: boolean
  readonly disabled: boolean
  readonly onToggle: (fullPath: string) => void
  readonly onOpen: (name: string) => void
}

class RemoteDirectoryEntryRow extends React.Component<IRemoteEntryRowProps> {
  private onCheckboxChange = () => {
    this.props.onToggle(this.props.fullPath)
  }

  private onRowClick = () => {
    if (this.props.disabled) {
      return
    }
    if (this.props.entry.isGitRepository) {
      this.props.onToggle(this.props.fullPath)
    } else {
      this.props.onOpen(this.props.entry.name)
    }
  }

  private onRowDoubleClick = () => {
    if (this.props.disabled) {
      return
    }
    this.props.onOpen(this.props.entry.name)
  }

  private onOpenClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    this.props.onOpen(this.props.entry.name)
  }

  public render() {
    const { entry, selected, disabled } = this.props
    const rowClassName = classNames('ssh-remote-entry', {
      'is-git-repo': entry.isGitRepository,
      'is-selected': selected,
    })

    return (
      <li className={rowClassName}>
        <Checkbox
          className="ssh-remote-entry-checkbox"
          value={selected ? CheckboxValue.On : CheckboxValue.Off}
          disabled={disabled}
          onChange={this.onCheckboxChange}
        />
        <button
          type="button"
          className="ssh-remote-entry-main"
          disabled={disabled}
          onClick={this.onRowClick}
          onDoubleClick={this.onRowDoubleClick}
          aria-label={
            entry.isGitRepository
              ? `${entry.name} (Git repository — click to select, double-click to open)`
              : `${entry.name} (Directory — click to open)`
          }
        >
          <Octicon
            className={classNames(
              'ssh-entry-icon',
              entry.isGitRepository
                ? 'ssh-entry-icon-repo'
                : 'ssh-entry-icon-dir'
            )}
            symbol={
              entry.isGitRepository ? octicons.repo : octicons.fileDirectory
            }
          />
          <span className="ssh-remote-entry-name">{entry.name}</span>
          {entry.isGitRepository ? (
            <span className="ssh-entry-git-badge">Git</span>
          ) : null}
        </button>
        {entry.isGitRepository ? (
          <Button
            className="ssh-remote-entry-open"
            disabled={disabled}
            onClick={this.onOpenClick}
            tooltip={`Open ${entry.name}`}
          >
            <Octicon symbol={octicons.chevronRight} />
          </Button>
        ) : null}
      </li>
    )
  }
}

interface IBrowseSSHRepositoriesProps {
  readonly dispatcher: Dispatcher
  readonly location: ISshRemoteLocation
  readonly initialPath: string
  readonly onDismissed: () => void
}

interface IBrowseSSHRepositoriesState {
  readonly currentPath: string
  readonly pathInput: string
  readonly filter: string
  readonly currentIsGitRepository: boolean
  readonly entries: ReadonlyArray<IRemoteDirectoryEntry>
  readonly selectedPaths: ReadonlySet<string>
  readonly error: string | null
  readonly busy: boolean
}

/**
 * Browse directories on a connected SSH host and multi-select Git
 * repositories to add to Desktop.
 */
export class BrowseSSHRepositories extends React.Component<
  IBrowseSSHRepositoriesProps,
  IBrowseSSHRepositoriesState
> {
  private alive = true
  private listRequest = 0

  public constructor(props: IBrowseSSHRepositoriesProps) {
    super(props)

    this.state = {
      currentPath: props.initialPath,
      pathInput: props.initialPath,
      filter: '',
      currentIsGitRepository: false,
      entries: [],
      selectedPaths: new Set<string>(),
      error: null,
      busy: true,
    }
  }

  private onPathInputChanged = (pathInput: string) => {
    this.setState({ pathInput, error: null })
  }

  private onPathInputKeyDown = (
    event: React.KeyboardEvent<HTMLInputElement>
  ) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      this.onListDirectory()
    }
  }

  private onFilterChanged = (filter: string) => {
    this.setState({ filter })
  }

  private onFilterKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  private onListDirectory = () => {
    const trimmed = this.state.pathInput.trim()
    if (trimmed.length === 0) {
      return
    }

    this.navigateTo(trimmed)
  }

  private onBrowseUp = () => {
    const parent = posix.dirname(this.state.currentPath)
    this.listDirectory(parent)
  }

  private onOpenDirectory = (name: string) => {
    const next = posix.join(this.state.currentPath, name)
    this.listDirectory(next)
  }

  private onTogglePath = (fullPath: string) => {
    this.setState(state => {
      const next = new Set(state.selectedPaths)
      if (next.has(fullPath)) {
        next.delete(fullPath)
      } else {
        next.add(fullPath)
      }
      return { selectedPaths: next, error: null }
    })
  }

  private onToggleCurrentPath = () => {
    this.onTogglePath(this.state.currentPath)
  }

  private onSelectAllGitRepos = () => {
    this.setState(state => {
      const next = new Set(state.selectedPaths)
      for (const entry of state.entries) {
        if (entry.isGitRepository) {
          next.add(posix.join(state.currentPath, entry.name))
        }
      }
      return { selectedPaths: next, error: null }
    })
  }

  private onClearSelection = () => {
    this.setState({ selectedPaths: new Set<string>(), error: null })
  }

  private onSubmit = () => {
    if (this.state.busy) {
      return
    }
    this.addSelectedRepositories()
  }

  public componentDidMount() {
    this.listDirectory(this.props.initialPath)
  }

  public componentWillUnmount() {
    this.alive = false
  }

  public render() {
    const {
      currentPath,
      pathInput,
      filter,
      currentIsGitRepository,
      selectedPaths,
      error,
      busy,
    } = this.state

    const filteredEntries = this.filteredEntries()
    const gitRepoEntries = this.state.entries.filter(e => e.isGitRepository)
    const selectedCount = selectedPaths.size
    const canAddCurrent = selectedCount === 0 && currentIsGitRepository
    const okButtonText =
      selectedCount > 0
        ? `Add ${selectedCount} ${
            selectedCount === 1 ? 'repository' : 'repositories'
          }`
        : canAddCurrent
        ? 'Add current repository'
        : 'Add repositories'

    const portSuffix =
      this.props.location.port === null ? '' : `:${this.props.location.port}`
    const hostLabel = `${this.props.location.user}@${this.props.location.hostname}${portSuffix}`

    return (
      <Dialog
        id="browse-ssh-repositories"
        title={
          __DARWIN__
            ? 'Select Remote Repositories'
            : 'Select remote repositories'
        }
        onSubmit={this.onSubmit}
        onDismissed={this.props.onDismissed}
        loading={busy}
        disabled={busy}
      >
        {error ? <DialogError>{error}</DialogError> : null}

        <DialogContent>
          <p className="ssh-remote-note">
            Connected to <strong>{hostLabel}</strong>. Check one or more Git
            repositories to add, or open a directory to browse deeper.
          </p>

          <Row className="ssh-remote-path-row">
            <Button
              className="ssh-remote-up-button"
              onClick={this.onBrowseUp}
              disabled={busy || currentPath === '/'}
              tooltip="Parent directory"
            >
              Up
            </Button>
            <TextBox
              className="ssh-remote-path-input"
              placeholder="/home/user/src"
              value={pathInput}
              onValueChanged={this.onPathInputChanged}
              onKeyDown={this.onPathInputKeyDown}
            />
            <Button onClick={this.onListDirectory} disabled={busy}>
              Open
            </Button>
          </Row>

          <Row className="ssh-remote-filter-row">
            <TextBox
              placeholder="Filter directories in current folder"
              value={filter}
              displayClearButton={true}
              prefixedIcon={octicons.search}
              onValueChanged={this.onFilterChanged}
              onKeyDown={this.onFilterKeyDown}
            />
          </Row>

          <div className="ssh-remote-toolbar">
            <span className="ssh-remote-selection-count">
              {selectedCount > 0
                ? `${selectedCount} ${
                    selectedCount === 1 ? 'repository' : 'repositories'
                  } selected`
                : currentIsGitRepository
                ? 'Current directory is a Git repository'
                : `${gitRepoEntries.length} Git ${
                    gitRepoEntries.length === 1 ? 'repository' : 'repositories'
                  } in folder`}
            </span>
            <div className="ssh-remote-toolbar-actions">
              {gitRepoEntries.length > 0 ? (
                <Button
                  className="ssh-remote-toolbar-button"
                  onClick={this.onSelectAllGitRepos}
                  disabled={busy}
                >
                  Select Git repos
                </Button>
              ) : null}
              {selectedCount > 0 ? (
                <Button
                  className="ssh-remote-toolbar-button"
                  onClick={this.onClearSelection}
                  disabled={busy}
                >
                  Clear
                </Button>
              ) : null}
            </div>
          </div>

          <div className="ssh-remote-browser">
            {currentIsGitRepository ? (
              <div
                className={classNames(
                  'ssh-remote-entry',
                  'ssh-remote-current-repo',
                  'is-git-repo',
                  { 'is-selected': selectedPaths.has(currentPath) }
                )}
              >
                <Checkbox
                  className="ssh-remote-entry-checkbox"
                  value={
                    selectedPaths.has(currentPath)
                      ? CheckboxValue.On
                      : CheckboxValue.Off
                  }
                  disabled={busy}
                  onChange={this.onToggleCurrentPath}
                />
                <button
                  type="button"
                  className="ssh-remote-entry-main"
                  disabled={busy}
                  onClick={this.onToggleCurrentPath}
                >
                  <Octicon
                    className="ssh-entry-icon ssh-entry-icon-repo"
                    symbol={octicons.repo}
                  />
                  <span className="ssh-remote-entry-name">
                    Current directory ({posix.basename(currentPath) || '/'})
                  </span>
                  <span className="ssh-entry-git-badge">Git</span>
                </button>
              </div>
            ) : null}

            {filteredEntries.length === 0 ? (
              <div className="ssh-remote-empty">
                {busy
                  ? 'Reading remote directory…'
                  : this.state.entries.length === 0
                  ? 'No subdirectories in this folder.'
                  : 'No matching directories.'}
              </div>
            ) : (
              <ul>
                {filteredEntries.map(entry => {
                  const fullPath = posix.join(currentPath, entry.name)
                  return (
                    <RemoteDirectoryEntryRow
                      key={entry.name}
                      entry={entry}
                      fullPath={fullPath}
                      selected={selectedPaths.has(fullPath)}
                      disabled={busy}
                      onToggle={this.onTogglePath}
                      onOpen={this.onOpenDirectory}
                    />
                  )
                })}
              </ul>
            )}
          </div>
        </DialogContent>

        <DialogFooter>
          <OkCancelButtonGroup
            okButtonText={okButtonText}
            okButtonDisabled={busy || (selectedCount === 0 && !canAddCurrent)}
          />
        </DialogFooter>
      </Dialog>
    )
  }

  private filteredEntries(): ReadonlyArray<IRemoteDirectoryEntry> {
    const query = this.state.filter.trim().toLowerCase()
    if (query.length === 0) {
      return this.state.entries
    }

    return this.state.entries.filter(entry =>
      entry.name.toLowerCase().includes(query)
    )
  }

  private navigateTo = async (inputPath: string) => {
    const request = ++this.listRequest
    this.setState({ busy: true, error: null })
    try {
      const expanded = await expandRemotePath(this.props.location, inputPath)
      if (!this.alive || request !== this.listRequest) {
        return
      }
      await this.listDirectoryWithRequest(expanded, request)
    } catch (error) {
      if (!this.alive || request !== this.listRequest) {
        return
      }
      this.setState({ error: errorMessage(error), busy: false })
    }
  }

  private listDirectory = async (directory: string) => {
    const request = ++this.listRequest
    await this.listDirectoryWithRequest(directory, request)
  }

  private listDirectoryWithRequest = async (
    directory: string,
    request: number
  ) => {
    this.setState({
      busy: true,
      error: null,
      currentPath: directory,
      pathInput: directory,
    })
    try {
      const listing = await listRemoteDirectoryEntries(
        this.props.location,
        directory
      )
      if (!this.alive || request !== this.listRequest) {
        return
      }
      this.setState({
        currentIsGitRepository: listing.currentIsGitRepository,
        entries: listing.entries,
        filter: '',
        busy: false,
      })
    } catch (error) {
      if (!this.alive || request !== this.listRequest) {
        return
      }
      this.setState({
        error: errorMessage(error),
        currentIsGitRepository: false,
        entries: [],
        busy: false,
      })
    }
  }

  private addSelectedRepositories = async () => {
    const targets =
      this.state.selectedPaths.size > 0
        ? Array.from(this.state.selectedPaths)
        : this.state.currentIsGitRepository
        ? [this.state.currentPath]
        : []

    if (targets.length === 0) {
      this.setState({ error: 'Select at least one Git repository to add.' })
      return
    }

    this.setState({ busy: true, error: null })
    try {
      const resolvedPaths = new Set<string>()
      for (const target of targets) {
        const remotePath = await expandRemotePath(this.props.location, target)
        const location = { ...this.props.location, remotePath }
        const probe = await probeSshRepository(
          formatSshRemoteLocation(location)
        )

        if (probe.kind === 'bare') {
          this.setState({
            error: `${remotePath}: Bare repositories are not currently supported.`,
          })
          return
        }

        if (probe.kind === 'unsafe') {
          this.setState({
            error: `${remotePath}: Git on the remote host rejected this repository (dubious ownership). On the remote host, run: git config --global --add safe.directory ${probe.path}`,
          })
          return
        }

        if (probe.kind === 'missing') {
          this.setState({ error: `${remotePath}: ${probe.message}` })
          return
        }

        resolvedPaths.add(probe.topLevelWorkingDirectory)
      }

      const repositories = await this.props.dispatcher.addRepositories(
        Array.from(resolvedPaths)
      )

      if (!this.alive) {
        return
      }

      if (repositories.length === 0) {
        this.setState({ error: 'Unable to add the selected repositories.' })
        return
      }

      this.props.onDismissed()
      this.props.dispatcher.closePopup(PopupType.ConnectToSSHHost)
      this.props.dispatcher.closeFoldout(FoldoutType.Repository)
      this.props.dispatcher.selectRepository(repositories[0])
      this.props.dispatcher.recordAddExistingRepository()
    } catch (error) {
      if (this.alive) {
        this.setState({ error: errorMessage(error) })
      }
    } finally {
      if (this.alive) {
        this.setState({ busy: false })
      }
    }
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) {
    return error.message
  }

  return 'The SSH operation failed.'
}
