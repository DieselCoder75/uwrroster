import { DndContext, DragOverlay, useDroppable, type CollisionDetection, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core'
import { useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { PageHero } from '../components/PageHero'
import { ViewOnly } from '../components/ViewOnly'
import { SaveStatus } from '../components/SaveStatus'
import { SearchBox } from '../components/SearchBox'
import { useI18n } from '../i18n'
import { POSITIONS, fullName, matchesSearch, type Player, type Position } from '../players/model'
import { usePlayers } from '../players/store'
import { ChipBody, PlayerChip, ZoneBox, autoScroll, collision, useDragSensors } from './dnd'
import { NumbersEditor } from './NumbersEditor'
import { editorOf, eventPlayer, findSquadVersion, visibleSquadVersions, squadNumberClashes, tournamentNumber, withEventPosition, type SquadVersion } from './model'
import { saveSquadVersion, useTournament } from './store'
import { SquadCompare, SquadVersionBar } from './SquadVersions'
import { useTeam } from '../teams/TeamProvider'

const SQUAD = 'SQUAD'
const POOL = 'POOL'
/** A position group inside the squad, e.g. SQUAD:DEF. Dropping there moves the player to that position for this event. */
type GroupZone = `${typeof SQUAD}:${Position}`
type Zone = typeof SQUAD | typeof POOL | GroupZone

const groupZone = (pos: Position): GroupZone => `${SQUAD}:${pos}`
const groupPosition = (zone: string): Position | null => {
  const pos = zone.startsWith(`${SQUAD}:`) ? zone.slice(SQUAD.length + 1) : ''
  return (POSITIONS as readonly string[]).includes(pos) ? (pos as Position) : null
}

// A position group sits inside the squad area, so the finger is over both: the group wins.
const squadCollision: CollisionDetection = (args) => {
  const hits = collision(args)
  const groups = hits.filter((h) => groupPosition(String(h.id)))
  return groups.length > 0 ? groups : hits
}

function GroupDrop({ pos, armed, onTap, children }: { pos: Position; armed: boolean; onTap: () => void; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: groupZone(pos) })
  return (
    <div
      ref={setNodeRef}
      className={`zone-group group-drop pos-${pos} ${isOver ? 'is-over' : ''} ${armed ? 'armed' : ''}`}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('.chip-player, input, button')) return
        // Handled here so the squad area around the group doesn't also take the tap.
        if (armed) {
          e.stopPropagation()
          onTap()
        }
      }}
    >
      {children}
    </div>
  )
}

/** Pick the tournament squad from the player pool. Game lineups are then picked from this squad. */
export function SquadPage() {
  const { tid = '' } = useParams()
  const { t } = useI18n()
  const { teamId, canCoach } = useTeam()
  const tournament = useTournament(teamId, tid)
  const players = usePlayers(teamId)
  const sensors = useDragSensors()
  const [selected, setSelected] = useState<string | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [pending, setPending] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [editingNumbers, setEditingNumbers] = useState(false)
  // The selection version open on the page (?v=), and the one it is compared with (?vs=).
  const [params, setParams] = useSearchParams()
  const by = editorOf(useAuth())

  for (const s of [tournament, players]) {
    if (s.status === 'loading') return <p className="muted">{t('app.loading')}</p>
    if (s.status === 'error') return <p className="error">{t('app.error', { message: s.message })}</p>
  }
  if (tournament.status !== 'ready' || players.status !== 'ready') return null

  const tour = tournament.data
  if (!tour) {
    return (
      <div className="stack">
        <Link to="/tournaments" className="back-link">
          {t('tournaments.back')}
        </Link>
        <p className="muted">{t('tournaments.notFound')}</p>
      </div>
    )
  }

  // Each coach can keep their own version of the selection; the page shows and edits the one picked.
  // Another coach's draft stays hidden until both have marked their versions done.
  const { visible, hidden } = visibleSquadVersions(tour, by?.email ?? null)
  const shown = { ...tour, squadVersions: visible }
  const version = findSquadVersion(shown, params.get('v'))
  const compareWith = params.get('vs') ? findSquadVersion(shown, params.get('vs')) : null
  // Show the number each player wears in this tournament.
  const poolPlayers = players.players
  // Show the position each player plays in this event, which a coach can change by dragging between groups.
  const all = poolPlayers.map((p) => ({ ...eventPlayer(version, p), number: tournamentNumber(tour, p) }))
  const usual = new Map(poolPlayers.map((p) => [p.id, p]))
  const byId = new Map(all.map((p) => [p.id, p]))
  const inSquad = new Set(version.squad)
  const squad = all.filter((p) => inSquad.has(p.id))
  // Active players only; inactive ones can be switched back on in the player pool.
  const pool = all.filter((p) => !inSquad.has(p.id) && p.active)
  const poolShown = pool.filter((p) => matchesSearch(p, query))
  const clashes = squadNumberClashes({ numbers: tour.numbers, squad: version.squad }, poolPlayers)
  const eventPositions = version.positions
  const camp = tour.kind === 'camp'

  // Compare with the version in use, or from it with the newest other version.
  const others = visible.filter((v) => v.id !== version.id)
  const compareDefault = (others.find((v) => v.id === tour.activeSquadVersion) ?? others[others.length - 1] ?? version).id

  function openVersion(changes: { v?: string; vs?: string | null }) {
    const next = new URLSearchParams(params)
    if (changes.v !== undefined) next.set('v', changes.v)
    if (changes.vs === null) next.delete('vs')
    else if (changes.vs !== undefined) next.set('vs', changes.vs)
    setParams(next, { replace: true })
  }

  /** Saves the open version's players and event positions. */
  function saveSelection(changes: Partial<Pick<SquadVersion, 'squad' | 'positions'>>) {
    return write(() => saveSquadVersion(teamId, tid, tour!, { ...version, ...changes }, by))
  }

  function persist(ids: Set<string>) {
    // Keep the pool's order so the squad reads the same everywhere.
    return saveSelection({ squad: ordered(ids) })
  }

  async function write(save: () => Promise<void>) {
    setPending((n) => n + 1)
    setError(null)
    try {
      await save()
    } catch (e) {
      setError(t('app.error', { message: (e as Error).message }))
    } finally {
      setPending((n) => n - 1)
    }
  }

  const ordered = (ids: Set<string>) => poolPlayers.filter((p) => ids.has(p.id)).map((p) => p.id)

  function place(playerId: string, zone: Zone) {
    const pos = groupPosition(zone)
    if (pos) return placeAt(playerId, pos)
    if (inSquad.has(playerId) === (zone === SQUAD)) return
    const next = new Set(inSquad)
    if (zone === SQUAD) return void persist(next.add(playerId))
    next.delete(playerId)
    // A player taken out of the squad goes back to their usual position.
    if (playerId in eventPositions) {
      const { [playerId]: _gone, ...positions } = eventPositions
      return void saveSelection({ squad: ordered(next), positions })
    }
    void persist(next)
  }

  /** Into the squad if needed, playing `pos` in this event; the player's usual position in the pool stays as it is. */
  function placeAt(playerId: string, pos: Position) {
    const p = usual.get(playerId)
    if (!p) return
    const positions = withEventPosition(eventPositions, p, pos)
    if (!inSquad.has(playerId)) return void saveSelection({ squad: ordered(new Set(inSquad).add(playerId)), positions })
    if ((eventPositions[playerId] ?? p.mainPosition) === pos) return
    void saveSelection({ positions })
  }

  function onZoneTap(zone: Zone) {
    if (!selected) return
    place(selected, zone)
    setSelected(null)
  }

  function onDragStart(e: DragStartEvent) {
    setDragging(String(e.active.id))
    setSelected(null)
  }

  function onDragEnd(e: DragEndEvent) {
    setDragging(null)
    if (e.over) place(String(e.active.id), e.over.id as Zone)
  }

  function chip(p: Player) {
    const clash = inSquad.has(p.id) && p.number !== null && clashes.has(p.number)
    return (
      <PlayerChip
        key={p.id}
        player={p}
        slot={null}
        clash={clash}
        selected={selected === p.id}
        onTap={() => setSelected((s) => (s === p.id ? null : p.id))}
        onDoubleTap={() => {
          setSelected(null)
          place(p.id, inSquad.has(p.id) ? POOL : SQUAD)
        }}
      />
    )
  }

  // The squad shows every position group, empty ones too, so a player can be dropped into any position.
  function squadGroups() {
    return POSITIONS.map((pos) => {
      const group = squad.filter((p) => p.mainPosition === pos)
      const armedHere = selected !== null && (byId.get(selected)?.mainPosition !== pos || !inSquad.has(selected))
      return (
        <GroupDrop key={pos} pos={pos} armed={armedHere} onTap={() => onZoneTap(groupZone(pos))}>
          <h3 className={`group-title pos-${pos}`}>
            {t(`slot.${pos}`)} <span className="muted">{group.length}</span>
          </h3>
          {group.map(chip)}
          {group.length === 0 && <span className="group-empty">{dragging || selected ? t('lineup.dropHere') : t('squad.groupEmpty')}</span>}
        </GroupDrop>
      )
    })
  }

  function grouped(list: Player[]) {
    return POSITIONS.map((pos) => {
      const group = list.filter((p) => p.mainPosition === pos)
      if (group.length === 0) return null
      return (
        <div key={pos} className="zone-group">
          <h3 className={`group-title pos-${pos}`}>
            {t(`slot.${pos}`)} <span className="muted">{group.length}</span>
          </h3>
          {group.map(chip)}
        </div>
      )
    })
  }

  const selectedPlayer = selected ? byId.get(selected) : undefined
  const draggingPlayer = dragging ? byId.get(dragging) : undefined
  const selectedInSquad = selected !== null && inSquad.has(selected)

  return (
    <div className="stack">
      <PageHero
        compact
        page="squad"
        top={
          <Link to={`/tournaments/${tid}`} className="back-link">
            ← {tour.name}
          </Link>
        }
        tag={t(camp ? 'camp.squadTag' : 'squad.tag')}
        title={t(camp ? 'camp.squadTitle' : 'squad.dialogTitle')}
        sub={t(camp ? 'camp.squadHelp' : 'squad.pageHelp')}
      />

      <SquadVersionBar
        tid={tid}
        tour={tour}
        version={version}
        visible={visible}
        hidden={hidden}
        by={by}
        playerIds={new Set(usual.keys())}
        onOpen={(id) => openVersion({ v: id })}
        onCompare={() => openVersion({ vs: compareDefault })}
        write={write}
      />

      {compareWith ? (
        <SquadCompare
          tour={shown}
          players={poolPlayers}
          a={version}
          b={compareWith}
          onChange={(a, b) => openVersion({ v: a, vs: b })}
          onClose={() => openVersion({ vs: null })}
        />
      ) : (
        <>
        <div className="lineup-bar">
          <strong className={camp ? '' : squad.length > tour.squadSize ? 'warn' : squad.length === tour.squadSize ? 'ok-text' : ''}>
            {t('squad.selected', { count: squad.length })}
            {!camp && ` / ${tour.squadSize}`}
          </strong>
          <SaveStatus pending={pending} />
          <span className="grow" />
          {canCoach && (
            <button className="btn btn-small" onClick={() => setEditingNumbers(true)} disabled={squad.length === 0}>
              {t('squad.numbers')}
            </button>
          )}
        </div>

        {!canCoach && <ViewOnly />}
        {error && <p className="error">{error}</p>}
        {[...clashes].map((n) => (
          <p key={n} className="notice warn-notice small">
            {t('squad.numberClash', { number: n })} {t('squad.numberFix')}
          </p>
        ))}

        <p className="muted small">{t('squad.hint')}</p>
        {/* Floats over the page so selecting doesn't move the chips under a second tap. */}
        {selectedPlayer && (
          <div className="notice select-hint" role="status">
            <span>{t('lineup.selected', { name: fullName(selectedPlayer) })}</span>
            {/* Long lists on phones: move the tapped player without scrolling to the other area. */}
            <button className="btn btn-small btn-primary" onClick={() => onZoneTap(selectedInSquad ? POOL : SQUAD)}>
              {selectedInSquad ? t('squad.toPool') : t(camp ? 'camp.toCamp' : 'squad.toSquad')}
            </button>
            <button className="btn btn-small" onClick={() => setSelected(null)}>
              {t('lineup.cancelSelect')}
            </button>
          </div>
        )}

        <DndContext sensors={sensors} collisionDetection={squadCollision} autoScroll={autoScroll} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDragging(null)}>
          <div className="squad-layout" inert={!canCoach}>
            <ZoneBox
              zone={SQUAD}
              title={t(camp ? 'camp.participants' : 'squad.title')}
              count={squad.length}
              limit={camp ? undefined : tour.squadSize}
              armed={!!selected && !selectedInSquad}
              onTap={() => onZoneTap(SQUAD)}
            >
              {squad.length === 0 && <p className="muted small">{t('squad.emptyDrop')}</p>}
              {squadGroups()}
            </ZoneBox>

            <ZoneBox zone={POOL} title={t('squad.pool')} count={pool.length} armed={selectedInSquad} onTap={() => onZoneTap(POOL)}>
              <SearchBox value={query} onChange={setQuery} placeholder={t('players.search')} />
              {pool.length === 0 && <p className="muted small">{t('squad.poolEmpty')}</p>}
              {grouped(poolShown)}
            </ZoneBox>
          </div>

          <DragOverlay dropAnimation={null}>{draggingPlayer && <ChipBody player={draggingPlayer} slot={null} lifted />}</DragOverlay>
        </DndContext>

        {editingNumbers && (
          <NumbersEditor tournamentId={tid} squad={version.squad} numbers={tour.numbers} positions={version.positions} players={players.players} onClose={() => setEditingNumbers(false)} />
        )}
        </>
      )}
    </div>
  )
}
