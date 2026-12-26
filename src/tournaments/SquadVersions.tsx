import { useState } from 'react'
import { useI18n } from '../i18n'
import { formatStamp } from '../lib/dates'
import { POSITIONS, type Player } from '../players/model'
import { useTeam } from '../teams/TeamProvider'
import { sortSide } from './camp'
import { ChipBody } from './dnd'
import { compareSelections, editorName, eventPlayer, findSquadVersion, ownsVersion, tournamentNumber, versionLabel, type Editor, type SquadVersion, type Tournament } from './model'
import { createSquadVersion, deleteSquadVersion, saveSquadVersion, setActiveSquadVersion } from './store'
import { VersionSheet } from './VersionBar'

/** "#2 Kira's picks · Kira", so a coach finds their own version in the list. */
function optionLabel(v: SquadVersion): string {
  const by = editorName(v.createdBy)
  const label = by ? `${versionLabel(v)} · ${by}` : versionLabel(v)
  return v.ready ? `${label} ✓` : label
}

type BarProps = {
  tid: string
  tour: Tournament
  /** The version open on the page. */
  version: SquadVersion
  /** The versions this coach may see, and other coaches' drafts kept from them for now. */
  visible: SquadVersion[]
  hidden: SquadVersion[]
  by: Editor | null
  /** Players in the pool; a version can still list a player deleted since, who isn't counted. */
  playerIds: Set<string>
  onOpen: (versionId: string) => void
  onCompare: () => void
  write: (save: () => Promise<void>) => Promise<void>
}

/** Picks which selection version to look at and edit, and makes, renames, deletes, compares or puts versions in use. */
export function SquadVersionBar({ tid, tour, version, visible, hidden, by, playerIds, onOpen, onCompare, write }: BarProps) {
  const { t, lang } = useI18n()
  const { teamId, canCoach } = useTeam()
  const [sheet, setSheet] = useState<'new' | 'rename' | null>(null)
  const active = findSquadVersion(tour, null)
  const inUse = version.id === active.id
  const several = visible.length > 1
  const mine = canCoach && ownsVersion(version, by?.email ?? null)
  // One line per coach whose version is still hidden: done and waiting for this coach, or still being made.
  const waiting = [...new Map(hidden.map((v) => [v.createdBy?.email ?? '', v])).values()].map((v) => {
    const theirs = hidden.filter((h) => h.createdBy?.email === v.createdBy?.email)
    const done = theirs.some((h) => h.ready)
    return { name: editorName(v.createdBy), done }
  })

  function setReady(ready: boolean) {
    // A shared version nobody owns (e.g. from before versions) becomes the coach's own when they mark it done.
    void write(() => saveSquadVersion(teamId, tid, tour, { ...version, ready, createdBy: version.createdBy ?? by }, by))
  }

  const meta = [
    version.createdBy && t('version.created', { name: editorName(version.createdBy), when: formatStamp(version.createdAt, lang) }).trim(),
    version.updatedBy && t('version.updated', { name: editorName(version.updatedBy), when: formatStamp(version.updatedAt, lang) }).trim(),
  ].filter(Boolean)

  function onUse() {
    if (!window.confirm(t('selection.useConfirm', { name: versionLabel(version) }))) return
    void write(() => setActiveSquadVersion(teamId, tid, tour, version))
  }

  function onDelete() {
    if (!window.confirm(t('version.deleteConfirm', { name: versionLabel(version) }))) return
    onOpen(active.id)
    void write(() => deleteSquadVersion(teamId, tid, tour, version))
  }

  return (
    <section className="card version-bar">
      <div className="version-row">
        <label className="field grow">
          <span>{t('selection.title')}</span>
          <select value={version.id} onChange={(e) => onOpen(e.target.value)}>
            {visible.map((v) => (
              <option key={v.id} value={v.id}>
                {optionLabel(v)} ({v.squad.filter((id) => playerIds.has(id)).length}){v.id === active.id ? ` · ${t('version.inUse')}` : ''}
              </option>
            ))}
          </select>
        </label>
        {inUse ? (
          <span className="status-pill ok">✓ {t('version.inUse')}</span>
        ) : (
          canCoach && (
            <button className="btn btn-small btn-primary" onClick={onUse}>
              {t('version.use')}
            </button>
          )
        )}
      </div>
      {meta.length > 0 && <p className="muted small">{meta.join(' · ')}</p>}
      {!inUse && <p className="notice small">{t('selection.draft', { name: versionLabel(active) })}</p>}
      {mine && (
        <div className="ready-row">
          {version.ready ? (
            <>
              <span className="status-pill ok">✓ {t('selection.ready')}</span>
              <button className="btn btn-small" onClick={() => setReady(false)}>
                {t('selection.unready')}
              </button>
            </>
          ) : (
            <button className="btn btn-small btn-primary" onClick={() => setReady(true)}>
              ✓ {t('selection.markReady')}
            </button>
          )}
          <span className="muted small">{t(version.ready ? 'selection.readyHelpDone' : 'selection.readyHelp')}</span>
        </div>
      )}
      {waiting.map((w) => (
        <p key={w.name} className="notice small waiting-notice">
          {t(w.done ? 'selection.waitingDone' : 'selection.waitingDraft', { name: w.name })}
        </p>
      ))}
      <div className="version-actions">
        {canCoach && (
          <>
            <button className="btn btn-small" onClick={() => setSheet('new')}>
              + {t('version.new')}
            </button>
            <button className="btn btn-small" onClick={() => setSheet('rename')}>
              {t('version.rename')}
            </button>
            {!inUse && (
              <button className="btn btn-small btn-danger" onClick={onDelete}>
                {t('version.delete')}
              </button>
            )}
          </>
        )}
        {several && (
          <button className="btn btn-small btn-compare" onClick={onCompare}>
            ⇄ {t('selection.compare')}
          </button>
        )}
      </div>
      {!several && canCoach && <p className="muted small">{t('selection.help')}</p>}

      {sheet && (
        <VersionSheet
          mode={sheet}
          versions={visible}
          version={version}
          text={{ emptyBase: t('selection.emptyBase') }}
          onClose={() => setSheet(null)}
          onSubmit={(name, base) => {
            setSheet(null)
            if (sheet === 'rename') return void write(() => saveSquadVersion(teamId, tid, tour, { ...version, name }, by))
            const { id, saved } = createSquadVersion(teamId, tid, tour, base, name, by)
            onOpen(id)
            void write(() => saved)
          }}
        />
      )}
    </section>
  )
}

type Highlight = 'diff' | 'same'

type CompareProps = {
  tour: Tournament
  players: Player[]
  a: SquadVersion
  b: SquadVersion
  onChange: (a: string, b: string) => void
  onClose: () => void
}

/** Two selection versions side by side, with either the differences or the shared picks highlighted. */
export function SquadCompare({ tour, players, a, b, onChange, onClose }: CompareProps) {
  const { t } = useI18n()
  const [highlight, setHighlight] = useState<Highlight>('diff')
  const usual = new Map(players.map((p) => [p.id, p]))
  // Players deleted from the pool can still be listed in an older version; they are left out.
  const known = (v: SquadVersion) => ({ squad: v.squad.filter((id) => usual.has(id)), positions: v.positions })
  const diff = compareSelections(known(a), known(b), (id) => usual.get(id)?.mainPosition)

  function column(v: SquadVersion, other: SquadVersion, only: Set<string>) {
    const picked = sortSide(
      known(v).squad.map((id) => {
        const p = usual.get(id)!
        return { ...eventPlayer(v, p), number: tournamentNumber(tour, p) }
      }),
    )
    return (
      <section className="card compare-col">
        <header className="compare-head">
          <h2>{versionLabel(v)}</h2>
          <span className="zone-count">{picked.length}</span>
        </header>
        {v.createdBy && <p className="muted small compare-by">{editorName(v.createdBy)}</p>}
        {POSITIONS.map((pos) => {
          const group = picked.filter((p) => p.mainPosition === pos)
          return (
            <div key={pos} className="zone-group">
              <h3 className={`group-title pos-${pos}`}>
                {t(`slot.${pos}`)} <span className="muted">{group.length}</span>
              </h3>
              {group.map((p) => {
                const kind = only.has(p.id) ? 'only' : diff.moved.has(p.id) ? 'moved' : 'same'
                const lit = highlight === 'same' ? kind === 'same' : kind !== 'same'
                const otherPos = other.positions[p.id] ?? usual.get(p.id)!.mainPosition
                return (
                  <div key={p.id} className={`compare-item cmp-${kind} ${lit ? `lit lit-${highlight}` : 'dim'}`}>
                    <ChipBody player={p} slot={null} compact />
                    {kind === 'only' && <span className="cmp-mark">{t('selection.onlyHere')}</span>}
                    {kind === 'moved' && (
                      <span className="cmp-mark" title={t('selection.movedTitle', { pos: t(`pos.${otherPos}`), name: versionLabel(other) })}>
                        ⇄ {t(`pos.short.${otherPos}`)}
                      </span>
                    )}
                  </div>
                )
              })}
              {group.length === 0 && <span className="group-empty">{t('squad.groupEmpty')}</span>}
            </div>
          )
        })}
      </section>
    )
  }

  return (
    <div className="stack">
      <section className="card compare-bar">
        <div className="compare-pick">
          <label className="field">
            <span>{t('selection.versionA')}</span>
            <select value={a.id} onChange={(e) => onChange(e.target.value, b.id)}>
              {tour.squadVersions.map((v) => (
                <option key={v.id} value={v.id}>
                  {optionLabel(v)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{t('selection.versionB')}</span>
            <select value={b.id} onChange={(e) => onChange(a.id, e.target.value)}>
              {tour.squadVersions.map((v) => (
                <option key={v.id} value={v.id}>
                  {optionLabel(v)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="compare-tools">
          <div className="segmented" role="radiogroup" aria-label={t('selection.highlight')}>
            {(['diff', 'same'] as Highlight[]).map((h) => (
              <button key={h} type="button" role="radio" aria-checked={highlight === h} className={highlight === h ? 'active' : ''} onClick={() => setHighlight(h)}>
                {t(h === 'diff' ? 'selection.showDiff' : 'selection.showSame')}
              </button>
            ))}
          </div>
          <button className="btn btn-small" onClick={onClose}>
            {t('selection.closeCompare')}
          </button>
        </div>
        <p className="compare-summary small">
          <span className="cmp-count cmp-same">{t('selection.countSame', { count: diff.same.size })}</span>
          {diff.moved.size > 0 && <span className="cmp-count cmp-moved">{t('selection.countMoved', { count: diff.moved.size })}</span>}
          <span className="cmp-count cmp-only">{t('selection.countOnly', { name: versionLabel(a), count: diff.onlyA.size })}</span>
          <span className="cmp-count cmp-only">{t('selection.countOnly', { name: versionLabel(b), count: diff.onlyB.size })}</span>
        </p>
        {a.id === b.id && <p className="muted small">{t('selection.sameVersion')}</p>}
      </section>

      <div className="compare-cols">
        {column(a, b, diff.onlyA)}
        {column(b, a, diff.onlyB)}
      </div>
    </div>
  )
}
