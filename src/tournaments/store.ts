import {
  addDoc,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDocs,
  onSnapshot,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore'
import { useEffect, useState } from 'react'
import { db } from '../firebase'
import { todayIso } from '../lib/dates'
import {
  DEFAULT_SQUAD_SIZE,
  FIRST_VERSION,
  SLOTS,
  emptyLineup,
  findSquadVersion,
  findVersion,
  nextVersionIndex,
  sortGames,
  sortTournaments,
  type Editor,
  type Game,
  type GameInput,
  type Lineup,
  type LineupVersion,
  type SquadVersion,
  type Tournament,
  type TournamentInput,
} from './model'
import { POSITIONS, type Position } from '../players/model'
import { DEFAULT_POOLS, emptyPool, type CampPool } from './camp'

const tournamentsCol = (teamId: string) => collection(db, 'teams', teamId, 'tournaments')
const gamesCol = (teamId: string, tid: string) => collection(db, 'teams', teamId, 'tournaments', tid, 'games')

const str = (v: unknown) => (typeof v === 'string' ? v : '')
const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

function tournamentFromDoc(id: string, d: Record<string, unknown>): Tournament {
  const kind = d.kind === 'camp' ? 'camp' : 'tournament'
  const squad = ids(d.squad)
  const positions = positionMap(d.positions)
  const activeSquadVersion = str(d.activeSquadVersion)
  return {
    squadVersions: squadVersionsFrom(d, squad, positions, activeSquadVersion),
    activeSquadVersion,
    id,
    kind,
    name: str(d.name),
    location: str(d.location),
    startDate: str(d.startDate),
    endDate: str(d.endDate),
    squadSize: typeof d.squadSize === 'number' ? d.squadSize : DEFAULT_SQUAD_SIZE,
    squad,
    numbers: numberMap(d.numbers),
    positions,
    pools: poolsFrom(d.pools, kind),
  }
}

/**
 * The event's selection versions. The squad and positions at the top of the document are the version in use
 * (other writes, such as deleting a player, change only those), so they win over that version's stored copy.
 * Events from before versions have their selection as the first version.
 */
function squadVersionsFrom(d: Record<string, unknown>, squad: string[], positions: Record<string, Position>, active: string): SquadVersion[] {
  const raw = d.squadVersions && typeof d.squadVersions === 'object' ? (d.squadVersions as Record<string, unknown>) : {}
  const list = Object.entries(raw)
    .filter(([, v]) => v && typeof v === 'object')
    .map(([id, v]): SquadVersion => {
      const x = v as Record<string, unknown>
      const inUse = id === active
      return {
        id,
        index: typeof x.index === 'number' ? x.index : 0,
        name: str(x.name),
        squad: inUse ? squad : ids(x.squad),
        positions: inUse ? positions : positionMap(x.positions),
        ready: x.ready === true,
        createdBy: editorFrom(x.createdBy),
        createdAt: millis(x.createdAt),
        updatedBy: editorFrom(x.updatedBy),
        updatedAt: millis(x.updatedAt),
      }
    })
  if (list.some((v) => v.id === active)) return list.sort((a, b) => a.index - b.index)
  return [{ id: FIRST_VERSION, index: 1, name: '', squad, positions, ready: false, createdBy: null, createdAt: 0, updatedBy: null, updatedAt: 0 }]
}

function poolsFrom(v: unknown, kind: string): CampPool[] {
  const list = Array.isArray(v)
    ? v
        .filter((x) => x && typeof x === 'object')
        .map((x: Record<string, unknown>, i): CampPool => ({ id: str(x.id) || `p${i + 1}`, name: str(x.name), blue: ids(x.blue), white: ids(x.white) }))
    : []
  // A camp always has at least one pool to split players into.
  if (kind === 'camp' && list.length === 0) return Array.from({ length: DEFAULT_POOLS }, (_, i) => emptyPool(`p${i + 1}`))
  return list
}

function positionMap(v: unknown): Record<string, Position> {
  const out: Record<string, Position> = {}
  for (const [k, p] of Object.entries((v ?? {}) as Record<string, unknown>)) if ((POSITIONS as readonly unknown[]).includes(p)) out[k] = p as Position
  return out
}

function numberMap(v: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [k, n] of Object.entries((v ?? {}) as Record<string, unknown>)) if (typeof n === 'number') out[k] = n
  return out
}

function lineupFrom(v: unknown): Lineup {
  const raw = (v ?? {}) as Record<string, unknown>
  const lineup = emptyLineup()
  for (const s of SLOTS) lineup[s] = ids(raw[s])
  return lineup
}

const millis = (v: unknown) => (v instanceof Timestamp ? v.toMillis() : 0)

function editorFrom(v: unknown): Editor | null {
  const raw = (v ?? {}) as Record<string, unknown>
  return typeof raw.email === 'string' ? { email: raw.email, name: str(raw.name) } : null
}

function versionsFrom(d: Record<string, unknown>, gameCreatedAt: number): LineupVersion[] {
  const raw = d.versions && typeof d.versions === 'object' ? (d.versions as Record<string, unknown>) : {}
  const list = Object.entries(raw)
    .filter(([, v]) => v && typeof v === 'object')
    .map(([id, v]): LineupVersion => {
      const x = v as Record<string, unknown>
      return {
        id,
        index: typeof x.index === 'number' ? x.index : 0,
        name: str(x.name),
        lineup: lineupFrom(x.lineup),
        lineup2: x.lineup2 ? lineupFrom(x.lineup2) : null,
        createdBy: editorFrom(x.createdBy),
        createdAt: millis(x.createdAt),
        updatedBy: editorFrom(x.updatedBy),
        updatedAt: millis(x.updatedAt),
      }
    })
  if (list.length > 0) return list.sort((a, b) => a.index - b.index)
  // Games from before versions: their lineup is the first version.
  return [
    {
      id: FIRST_VERSION,
      index: 1,
      name: '',
      lineup: lineupFrom(d.lineup),
      lineup2: d.lineup2 ? lineupFrom(d.lineup2) : null,
      createdBy: null,
      createdAt: gameCreatedAt,
      updatedBy: null,
      updatedAt: 0,
    },
  ]
}

function gameFromDoc(id: string, d: Record<string, unknown>): Game {
  const createdAt = millis(d.createdAt)
  const versions = versionsFrom(d, createdAt)
  const activeVersion = str(d.activeVersion)
  const active = findVersion({ versions, activeVersion }, null)
  return {
    id,
    opponent: str(d.opponent),
    date: str(d.date),
    time: str(d.time),
    cap: d.cap === 'blue' || d.cap === 'white' ? d.cap : null,
    label: str(d.label),
    lineup: active.lineup,
    lineup2: active.lineup2,
    versions,
    activeVersion,
    createdAt,
  }
}

export type Loadable<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: T }

function useSnapshot<T>(subscribe: (set: (s: Loadable<T>) => void) => () => void, deps: string[]): Loadable<T> {
  const key = deps.join('/')
  const [state, setState] = useState<{ key: string; value: Loadable<T> }>({ key, value: { status: 'loading' } })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => subscribe((value) => setState({ key, value })), deps)
  // Another tournament's data is never shown while this one's loads.
  return state.key === key ? state.value : { status: 'loading' }
}

export function useTournaments(teamId: string): Loadable<Tournament[]> {
  return useSnapshot(
    (set) =>
      onSnapshot(
        tournamentsCol(teamId),
        (snap) => set({ status: 'ready', data: sortTournaments(snap.docs.map((d) => tournamentFromDoc(d.id, d.data())), todayIso()) }),
        (e) => set({ status: 'error', message: e.message }),
      ),
    [teamId],
  )
}

export function useTournament(teamId: string, tid: string): Loadable<Tournament | null> {
  return useSnapshot(
    (set) =>
      onSnapshot(
        doc(tournamentsCol(teamId), tid),
        (snap) => set({ status: 'ready', data: snap.exists() ? tournamentFromDoc(snap.id, snap.data()) : null }),
        (e) => set({ status: 'error', message: e.message }),
      ),
    [teamId, tid],
  )
}

export function useGames(teamId: string, tid: string): Loadable<Game[]> {
  return useSnapshot(
    (set) =>
      onSnapshot(
        gamesCol(teamId, tid),
        (snap) =>
          // A game added a moment ago has no server time yet; the estimate keeps it last.
          set({ status: 'ready', data: sortGames(snap.docs.map((d) => gameFromDoc(d.id, d.data({ serverTimestamps: 'estimate' })))) }),
        (e) => set({ status: 'error', message: e.message }),
      ),
    [teamId, tid],
  )
}

/** Returns the tournament id straight away (also offline) and the write to wait for. */
export function saveTournament(teamId: string, id: string | null, input: TournamentInput): { id: string; saved: Promise<void> } {
  const data = { ...input, name: input.name.trim(), location: input.location.trim(), updatedAt: serverTimestamp() }
  if (id) {
    // The squad and its numbers are saved on the squad page; leaving them out here means an edit made in the
    // tournament dialog never puts back an older squad that another coach (or tab) has changed meanwhile.
    const { squad: _squad, numbers: _numbers, positions: _positions, ...details } = data
    return { id, saved: setDoc(doc(tournamentsCol(teamId), id), details, { merge: true }) }
  }
  const ref = doc(tournamentsCol(teamId))
  return { id: ref.id, saved: setDoc(ref, { ...data, createdAt: serverTimestamp() }) }
}

/** The shirt numbers squad players wear in this event; they are shared by every selection version. */
export function saveNumbers(teamId: string, tid: string, numbers: Record<string, number>): Promise<void> {
  return updateDoc(doc(tournamentsCol(teamId), tid), { numbers, updatedAt: serverTimestamp() })
}

/** A selection version as stored. `by` is who is saving it now; null keeps the last editor as it was. */
function squadVersionData(v: SquadVersion, by: Editor | null) {
  return {
    index: v.index,
    name: v.name.trim(),
    squad: v.squad,
    positions: v.positions,
    ready: v.ready,
    createdBy: v.createdBy,
    createdAt: v.createdAt ? Timestamp.fromMillis(v.createdAt) : serverTimestamp(),
    updatedBy: by ?? v.updatedBy,
    updatedAt: by ? serverTimestamp() : v.updatedAt ? Timestamp.fromMillis(v.updatedAt) : null,
  }
}

/**
 * Applies changes to an event's selection versions. The squad and positions at the top always mirror the version
 * in use, so games, camps and the playing load keep reading them, and an event from before versions gets its
 * selection stored as the first version on its first change.
 */
function updateSelection(teamId: string, tid: string, tour: Tournament, changes: Record<string, unknown>, active: SquadVersion): Promise<void> {
  const data: Record<string, unknown> = {}
  if (!tour.squadVersions.some((v) => v.id === tour.activeSquadVersion)) {
    const first = tour.squadVersions[0]
    data[`squadVersions.${first.id}`] = squadVersionData(first, null)
  }
  return updateDoc(doc(tournamentsCol(teamId), tid), {
    ...data,
    ...changes,
    activeSquadVersion: active.id,
    squad: active.squad,
    positions: active.positions,
    updatedAt: serverTimestamp(),
  })
}

/** Saves a changed selection version: its players, their event positions or its name. */
export function saveSquadVersion(teamId: string, tid: string, tour: Tournament, version: SquadVersion, by: Editor | null): Promise<void> {
  const active = findSquadVersion(tour, null)
  return updateSelection(teamId, tid, tour, { [`squadVersions.${version.id}`]: squadVersionData(version, by) }, active.id === version.id ? version : active)
}

/**
 * Adds a selection version, copied from `base` or empty. Unlike lineup versions it is not put in use, so one
 * coach's draft never changes the selection the games use. Returns its id straight away (also offline).
 */
export function createSquadVersion(
  teamId: string,
  tid: string,
  tour: Tournament,
  base: SquadVersion | null,
  name: string,
  by: Editor | null,
): { id: string; saved: Promise<void> } {
  const id = doc(tournamentsCol(teamId)).id
  const version: SquadVersion = {
    id,
    index: nextVersionIndex(tour.squadVersions),
    name,
    squad: base?.squad ?? [],
    positions: base?.positions ?? {},
    ready: false,
    createdBy: by,
    createdAt: 0,
    updatedBy: null,
    updatedAt: 0,
  }
  return { id, saved: updateSelection(teamId, tid, tour, { [`squadVersions.${id}`]: squadVersionData(version, by) }, findSquadVersion(tour, null)) }
}

/** Puts a selection version in use. The one in use until now keeps its players as they are at the top. */
export function setActiveSquadVersion(teamId: string, tid: string, tour: Tournament, version: SquadVersion): Promise<void> {
  const current = findSquadVersion(tour, null)
  return updateSelection(teamId, tid, tour, { [`squadVersions.${current.id}`]: squadVersionData(current, null) }, version)
}

/** Removes a selection version that is not in use. */
export function deleteSquadVersion(teamId: string, tid: string, tour: Tournament, version: SquadVersion): Promise<void> {
  return updateSelection(teamId, tid, tour, { [`squadVersions.${version.id}`]: deleteField() }, findSquadVersion(tour, null))
}

export function savePools(teamId: string, tid: string, pools: CampPool[]): Promise<void> {
  return updateDoc(doc(tournamentsCol(teamId), tid), { pools, updatedAt: serverTimestamp() })
}

/** Deletes a tournament and its games (Firestore doesn't remove subcollections on its own). */
export async function deleteTournament(teamId: string, tid: string): Promise<void> {
  const games = await getDocs(gamesCol(teamId, tid))
  const batch = writeBatch(db)
  games.forEach((g) => batch.delete(g.ref))
  batch.delete(doc(tournamentsCol(teamId), tid))
  await batch.commit()
}

/** A version as stored. `by` is who is saving it now; null keeps the last editor as it was. */
function versionData(v: LineupVersion, by: Editor | null) {
  return {
    index: v.index,
    name: v.name.trim(),
    lineup: v.lineup,
    lineup2: v.lineup2,
    createdBy: v.createdBy,
    createdAt: v.createdAt ? Timestamp.fromMillis(v.createdAt) : serverTimestamp(),
    updatedBy: by ?? v.updatedBy,
    updatedAt: by ? serverTimestamp() : v.updatedAt ? Timestamp.fromMillis(v.updatedAt) : null,
  }
}

/**
 * Applies changes to a game. The top-level lineup always mirrors the version in use, and a game from before
 * versions gets its lineup stored as the first version on its first change.
 */
function updateGame(teamId: string, tid: string, game: Game, changes: Record<string, unknown>, active: LineupVersion): Promise<void> {
  const data: Record<string, unknown> = {}
  if (!game.activeVersion) {
    const first = game.versions[0]
    data[`versions.${first.id}`] = versionData(first, null)
  }
  return updateDoc(doc(gamesCol(teamId, tid), game.id), {
    ...data,
    ...changes,
    activeVersion: active.id,
    lineup: active.lineup,
    lineup2: active.lineup2,
    updatedAt: serverTimestamp(),
  })
}

export async function saveGame(
  teamId: string,
  tid: string,
  id: string | null,
  input: Omit<GameInput, 'lineup' | 'lineup2' | 'versions' | 'activeVersion' | 'createdAt'>,
  by: Editor | null,
): Promise<void> {
  const data = { ...input, opponent: input.opponent.trim(), label: input.label.trim(), updatedAt: serverTimestamp() }
  if (id) {
    await setDoc(doc(gamesCol(teamId, tid), id), data, { merge: true })
    return
  }
  const first: LineupVersion = {
    id: FIRST_VERSION,
    index: 1,
    name: '',
    lineup: emptyLineup(),
    lineup2: null,
    createdBy: by,
    createdAt: 0,
    updatedBy: null,
    updatedAt: 0,
  }
  await addDoc(gamesCol(teamId, tid), {
    ...data,
    lineup: first.lineup,
    lineup2: first.lineup2,
    versions: { [first.id]: versionData(first, by) },
    activeVersion: first.id,
    createdAt: serverTimestamp(),
  })
}

/** Saves a changed version: its lineups or its name. A null second period follows the first. */
export function saveVersion(teamId: string, tid: string, game: Game, version: LineupVersion, by: Editor | null): Promise<void> {
  const active = findVersion(game, null)
  return updateGame(teamId, tid, game, { [`versions.${version.id}`]: versionData(version, by) }, active.id === version.id ? version : active)
}

/** Adds a version, copied from `base` or empty, and puts it in use. Returns its id straight away (also offline). */
export function createVersion(
  teamId: string,
  tid: string,
  game: Game,
  base: LineupVersion | null,
  name: string,
  by: Editor | null,
): { id: string; saved: Promise<void> } {
  // Firestore's own ids are letters and digits only, so they are safe in a field path.
  const id = doc(gamesCol(teamId, tid)).id
  const version: LineupVersion = {
    id,
    index: nextVersionIndex(game.versions),
    name,
    lineup: base?.lineup ?? emptyLineup(),
    lineup2: base?.lineup2 ?? null,
    createdBy: by,
    createdAt: 0,
    updatedBy: null,
    updatedAt: 0,
  }
  return { id, saved: updateGame(teamId, tid, game, { [`versions.${id}`]: versionData(version, by) }, version) }
}

export function setActiveVersion(teamId: string, tid: string, game: Game, version: LineupVersion): Promise<void> {
  return updateGame(teamId, tid, game, {}, version)
}

/** Removes a version that is not in use. */
export function deleteVersion(teamId: string, tid: string, game: Game, version: LineupVersion): Promise<void> {
  return updateGame(teamId, tid, game, { [`versions.${version.id}`]: deleteField() }, findVersion(game, null))
}

export function deleteGame(teamId: string, tid: string, gid: string): Promise<void> {
  return deleteDoc(doc(gamesCol(teamId, tid), gid))
}
