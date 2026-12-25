import { DndContext, DragOverlay, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core'
import { useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { PageHero } from '../components/PageHero'
import { ViewOnly } from '../components/ViewOnly'
import { SaveStatus } from '../components/SaveStatus'
import { useAuth } from '../auth/AuthProvider'
import { useI18n } from '../i18n'
import { formatDay } from '../lib/dates'
import { fullName } from '../players/model'
import { usePlayers } from '../players/store'
import { GameEditor } from './GameEditor'
import { GameName } from './GameName'
import { ChipBody, PlayerChip, ZoneBox, autoScroll, collision, useDragSensors } from './dnd'
import {
  GAME_SUBS,
  PERIODS,
  SLOTS,
  editorOf,
  emptyLineup,
  findVersion,
  gameLineups,
  lineupIds,
  movePlayer,
  moveProblem,
  pruneLineup,
  slotLimit,
  slotOf,
  substitutionsIn,
  summarize,
  tournamentLoad,
  eventPlayer,
  tournamentNumber,
  type Lineup,
  type Period,
  type Slot,
} from './model'
import { saveVersion, useGames, useTournament } from './store'
import { VersionBar } from './VersionBar'
import { useTeam } from '../teams/TeamProvider'

const POOL = 'POOL'
type Zone = Slot | typeof POOL

/** A fresh page per game, so a selection, an error or an open dialog doesn't carry over to the next game. */
export function LineupPage() {
  const { gid = '' } = useParams()
  return <GameLineup key={gid} />
}

function GameLineup() {
  const { tid = '', gid = '' } = useParams()
  const { t, lang } = useI18n()
  const { teamId, canCoach } = useTeam()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const period: Period = params.get('period') === '2' ? 2 : 1
  const tournament = useTournament(teamId, tid)
  const games = useGames(teamId, tid)
  const players = usePlayers(teamId)
  const by = editorOf(useAuth())
  const [selected, setSelected] = useState<string | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [pending, setPending] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [editingGame, setEditingGame] = useState(false)

  const sensors = useDragSensors()

  for (const s of [tournament, games, players]) {
    if (s.status === 'loading') return <p className="muted">{t('app.loading')}</p>
    if (s.status === 'error') return <p className="error">{t('app.error', { message: s.message })}</p>
  }
  if (tournament.status !== 'ready' || games.status !== 'ready' || players.status !== 'ready') return null

  const tour = tournament.data
  const gameIndex = games.data.findIndex((g) => g.id === gid)
  const game = games.data[gameIndex]
  if (!tour || !game) {
    return (
      <div className="stack">
        <Link to={tour ? `/tournaments/${tid}` : '/tournaments'} className="back-link">
          ← {tour?.name ?? t('tournaments.title')}
        </Link>
        <p className="muted">{t('game.notFound')}</p>
      </div>
    )
  }

  // Show the number each player wears in this tournament.
  const byId = new Map(players.players.map((p) => [p.id, { ...eventPlayer(tour, p), number: tournamentNumber(tour, p) }]))
  const squad = tour.squad.filter((id) => byId.has(id))
  // The version open here; any version can be edited, the one in use counts elsewhere.
  const version = findVersion(game, params.get('v'))
  // Firestore applies our own writes to the snapshot immediately, so the game doc is the single source of truth.
  const { first, second, secondSame } = gameLineups(version, squad)
  const lineup = period === 1 ? first : second
  // The second period is played by the same 15 who were named for the start.
  const starting15 = lineupIds(first)
  const pool = (period === 1 ? squad : starting15).filter((id) => slotOf(lineup, id) === null)
  const sum = summarize(lineup)
  const subsIn = new Set(substitutionsIn(first, second))
  const subsOut = new Set(substitutionsIn(second, first))
  // How much each player plays in the rest of the tournament, to share the load evenly.
  const otherLoad = tournamentLoad(
    games.data.filter((g) => g.id !== gid),
    squad,
  )
  const loadOf = (id: string) => otherLoad.get(id)?.periods ?? 0
  const periodDone = (p: Period) => summarize(p === 1 ? first : second).complete
  const prevGame = games.data[gameIndex - 1]
  const nextGame = games.data[gameIndex + 1]
  // The nearest earlier game with someone from this squad in its lineup.
  const copySource = games.data
    .slice(0, gameIndex)
    .reverse()
    .find((g) => lineupIds(pruneLineup(g.lineup, squad)).length > 0)

  async function persist(next: Lineup | null) {
    const changed = period === 1 ? { ...version, lineup: next ?? emptyLineup() } : { ...version, lineup2: next }
    await write(() => saveVersion(teamId, tid, game, changed, by))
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

  function place(playerId: string, zone: Zone) {
    const to = zone === POOL ? null : zone
    if (slotOf(lineup, playerId) === to) return
    const problem = moveProblem(lineup, playerId, to, period, starting15)
    if (problem) {
      setError(t(`lineup.problem.${problem}`))
      return
    }
    // The first change to the second period turns the copy of the first period into its own lineup.
    void persist(movePlayer(lineup, playerId, to))
  }

  function onChipTap(playerId: string) {
    setSelected((s) => (s === playerId ? null : playerId))
  }

  // Double tap: a player not in the lineup goes to their main position, a placed player comes out.
  function onChipDoubleTap(playerId: string) {
    setSelected(null)
    if (slotOf(lineup, playerId) !== null) return place(playerId, POOL)
    const p = byId.get(playerId)
    if (!p) return
    if (lineup[p.mainPosition].length >= slotLimit(p.mainPosition)) {
      setError(t('lineup.positionFull', { pos: t(`slot.${p.mainPosition}`) }))
      return
    }
    place(playerId, p.mainPosition)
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

  function onCopy() {
    if (!copySource) return
    if (!window.confirm(t('lineup.copyConfirm', { name: copySource.label || copySource.opponent }))) return
    void write(() => saveVersion(teamId, tid, game, { ...version, lineup: pruneLineup(copySource.lineup, squad), lineup2: copySource.lineup2 }, by))
  }

  // Clears both periods: otherwise an old second period would come back as the first one is picked again.
  function onClear() {
    if (window.confirm(t('lineup.clearConfirm'))) void write(() => saveVersion(teamId, tid, game, { ...version, lineup: emptyLineup(), lineup2: null }, by))
  }

  function onSameAsFirst() {
    if (window.confirm(t('lineup.sameAsFirstConfirm'))) void persist(null)
  }

  function setView(p: Period, versionId: string | null) {
    setSelected(null)
    setError(null)
    const next: Record<string, string> = {}
    if (p === 2) next.period = '2'
    if (versionId) next.v = versionId
    setParams(next, { replace: true })
  }

  const setPeriod = (p: Period) => setView(p, params.get('v'))

  function noteFor(id: string) {
    if (period !== 2) return undefined
    if (subsIn.has(id)) return { text: t('lineup.subIn'), kind: 'in' as const }
    if (subsOut.has(id)) return { text: t('lineup.subOut'), kind: 'out' as const }
    return undefined
  }

  const selectedPlayer = selected ? byId.get(selected) : undefined
  const draggingPlayer = dragging ? byId.get(dragging) : undefined

  return (
    <div className="stack">
      <PageHero
        compact
        page="lineup"
        top={
          <Link to={`/tournaments/${tid}`} className="back-link">
            ← {tour.name}
          </Link>
        }
        tag={t('lineup.tag')}
        title={
          <span className="game-heading">
            <GameName game={game} big />
          </span>
        }
        sub={[formatDay(game.date, lang), game.time, game.label, game.cap ? t(`cap.${game.cap}`) : ''].filter(Boolean).join(' · ')}
        actions={
          <>
            <span className="game-nav-arrows">
          {prevGame && (
            <Link to={`/tournaments/${tid}/games/${prevGame.id}`} className="btn btn-small" aria-label="previous">
              ‹
            </Link>
          )}
          {nextGame && (
            <Link to={`/tournaments/${tid}/games/${nextGame.id}`} className="btn btn-small" aria-label="next">
              ›
            </Link>
          )}
            </span>
            {canCoach && (
              <button className="btn btn-small" onClick={() => setEditingGame(true)}>
                {t('game.edit')}
              </button>
            )}
          </>
        }
      />

      <VersionBar tid={tid} game={game} version={version} by={by} onOpen={(id) => setView(period, id)} write={write} />

      <div className="segmented period-tabs" role="tablist">
        {PERIODS.map((p) => (
          <button key={p} role="tab" aria-selected={period === p} className={period === p ? 'active' : ''} onClick={() => setPeriod(p)}>
            {periodDone(p) && '✓ '}
            {t('lineup.period', { n: p })}
          </button>
        ))}
      </div>

      <div className="lineup-bar">
        <strong className={sum.complete ? 'ok-text' : ''}>
          {sum.complete && '✓ '}
          {t(period === 1 ? 'lineup.summary' : 'lineup.summary2', { inGame: sum.inGame, subs: sum.subs })}
        </strong>
        {period === 2 && (
          <strong className={subsIn.size > 0 ? '' : 'muted'}>
            {t('lineup.subsCount', { count: subsIn.size, max: GAME_SUBS })}
          </strong>
        )}
        <SaveStatus pending={pending} />
        <span className="grow" />
        {canCoach && period === 1 && copySource && (
          <button className="btn btn-small" onClick={onCopy}>
            {t('lineup.copyFrom')}
          </button>
        )}
        {!canCoach ? null : period === 1 ? (
          <button className="btn btn-small" onClick={onClear} disabled={sum.inGame + sum.subs === 0}>
            {t('lineup.clear')}
          </button>
        ) : (
          !secondSame && (
            <button className="btn btn-small" onClick={onSameAsFirst}>
              {t('lineup.sameAsFirst')}
            </button>
          )
        )}
      </div>

      {period === 2 && squad.length > 0 && (
        <p className="muted small">{secondSame ? t('lineup.period2Same') : t('lineup.period2Help')}</p>
      )}

      {!canCoach && <ViewOnly />}
      {error && <p className="error">{error}</p>}

      {squad.length === 0 ? (
        <p className="notice">
          {t('lineup.noSquad')} <Link to={`/tournaments/${tid}`}>→ {tour.name}</Link>
        </p>
      ) : (
        <>
          <p className="muted small">{t('lineup.hint')}</p>
          {/* Floats over the page so selecting doesn't move the chips under a second tap. */}
          {selectedPlayer && (
            <div className="notice select-hint" role="status">
              <span>{t('lineup.selected', { name: fullName(selectedPlayer) })}</span>
              <button className="btn btn-small" onClick={() => setSelected(null)}>
                {t('lineup.cancelSelect')}
              </button>
            </div>
          )}

          <DndContext sensors={sensors} collisionDetection={collision} autoScroll={autoScroll} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDragging(null)}>
            <div className="lineup-layout" inert={!canCoach}>
              <div className="zones">
                {SLOTS.map((slot) => (
                  <ZoneBox
                    key={slot}
                    zone={slot}
                    title={t(`slot.${slot}`)}
                    count={lineup[slot].length}
                    limit={slotLimit(slot)}
                    armed={!!selected}
                    seats
                    onTap={() => onZoneTap(slot)}
                  >
                    {lineup[slot].map((id) => {
                      const p = byId.get(id)
                      return p ? (
                        <PlayerChip
                          key={id}
                          player={p}
                          slot={slot}
                          selected={selected === id}
                          note={noteFor(id)}
                          load={loadOf(id)}
                          onTap={() => onChipTap(id)}
                          onDoubleTap={() => onChipDoubleTap(id)}
                        />
                      ) : null
                    })}
                  </ZoneBox>
                ))}
              </div>

              <ZoneBox
                zone={POOL}
                title={t(period === 1 ? 'lineup.available' : 'lineup.available2')}
                count={pool.length}
                armed={!!selected && slotOf(lineup, selected) !== null}
                onTap={() => onZoneTap(POOL)}
              >
                {pool.length === 0 && <p className="muted small">{t(period === 1 ? 'lineup.allPlaced' : 'lineup.allPlaced2')}</p>}
                {pool.map((id) => {
                  const p = byId.get(id)
                  return p ? (
                    <PlayerChip
                      key={id}
                      player={p}
                      slot={null}
                      selected={selected === id}
                      note={noteFor(id)}
                      load={loadOf(id)}
                      onTap={() => onChipTap(id)}
                      onDoubleTap={() => onChipDoubleTap(id)}
                    />
                  ) : null
                })}
              </ZoneBox>
            </div>

            <DragOverlay dropAnimation={null}>
              {draggingPlayer && <ChipBody player={draggingPlayer} slot={null} lifted />}
            </DragOverlay>
          </DndContext>
        </>
      )}

      {editingGame && (
        <GameEditor
          tournamentId={tid}
          game={game}
          defaultDate={tour.startDate}
          onClose={() => setEditingGame(false)}
          onDeleted={() => navigate(`/tournaments/${tid}`)}
        />
      )}
    </div>
  )
}
