import { addDoc, arrayRemove, collection, doc, getDocs, onSnapshot, serverTimestamp, setDoc, writeBatch } from 'firebase/firestore'
import { useEffect, useState } from 'react'
import { db } from '../firebase'
import { POSITIONS, fullName, normalizePlayer, sortPlayers, type Player, type PlayerInput, type Position } from './model'
import type { RosterEntry } from './websiteRoster'

const playersCol = (teamId: string) => collection(db, 'teams', teamId, 'players')

function fromDoc(id: string, d: Record<string, unknown>): Player {
  const pos = (v: unknown): v is Position => POSITIONS.includes(v as Position)
  return {
    id,
    number: typeof d.number === 'number' ? d.number : null,
    firstName: String(d.firstName ?? ''),
    lastName: String(d.lastName ?? ''),
    mainPosition: pos(d.mainPosition) ? d.mainPosition : 'ATT',
    otherPositions: Array.isArray(d.otherPositions) ? d.otherPositions.filter(pos) : [],
    locked: d.locked === true,
    captain: d.captain === 'captain' || d.captain === 'viceCaptain' ? d.captain : null,
    active: d.active !== false,
  }
}

export type PlayersState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; players: Player[] }

export function usePlayers(teamId: string): PlayersState {
  const [state, setState] = useState<PlayersState>({ status: 'loading' })
  useEffect(
    () =>
      onSnapshot(
        playersCol(teamId),
        (snap) => setState({ status: 'ready', players: sortPlayers(snap.docs.map((d) => fromDoc(d.id, d.data()))) }),
        (e) => setState({ status: 'error', message: e.message }),
      ),
    [teamId],
  )
  return state
}

export async function savePlayer(teamId: string, id: string | null, input: PlayerInput): Promise<void> {
  const data = { ...normalizePlayer(input), updatedAt: serverTimestamp() }
  if (id) await setDoc(doc(playersCol(teamId), id), data, { merge: true })
  else await addDoc(playersCol(teamId), { ...data, createdAt: serverTimestamp() })
}

/**
 * What to change in one event's document when a player is deleted: their place in the squad and in every
 * selection version, their event position and number, and their sides in the camp pools. Null when the event
 * doesn't mention them. Without this a deleted player would come back into the squad count when an older
 * selection version is put in use.
 */
export function withoutPlayer(d: Record<string, unknown>, id: string): Record<string, unknown> | null {
  const changes: Record<string, unknown> = {}
  const list = (v: unknown) => (Array.isArray(v) ? (v as unknown[]) : [])
  const map = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
  const dropKey = (m: Record<string, unknown>) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== id))

  if (list(d.squad).includes(id)) changes.squad = arrayRemove(id)
  if (id in map(d.positions)) changes.positions = dropKey(map(d.positions))
  if (id in map(d.numbers)) changes.numbers = dropKey(map(d.numbers))
  for (const [vid, raw] of Object.entries(map(d.squadVersions))) {
    const v = map(raw)
    if (list(v.squad).includes(id)) changes[`squadVersions.${vid}.squad`] = arrayRemove(id)
    if (id in map(v.positions)) changes[`squadVersions.${vid}.positions`] = dropKey(map(v.positions))
  }
  const pools = list(d.pools)
  if (pools.some((p) => list(map(p).blue).includes(id) || list(map(p).white).includes(id))) {
    changes.pools = pools.map((p) => {
      const pool = map(p)
      return { ...pool, blue: list(pool.blue).filter((x) => x !== id), white: list(pool.white).filter((x) => x !== id) }
    })
  }
  return Object.keys(changes).length > 0 ? changes : null
}

/** Deletes a player and takes them out of the team's events (squads, selection versions, camp pools). */
export async function deletePlayer(teamId: string, id: string): Promise<void> {
  // Every event is read: the player can be in a selection version that isn't in use, which a query can't find.
  const tournaments = await getDocs(collection(db, 'teams', teamId, 'tournaments'))
  const batch = writeBatch(db)
  tournaments.forEach((tour) => {
    const changes = withoutPlayer(tour.data(), id)
    if (changes) batch.update(tour.ref, { ...changes, updatedAt: serverTimestamp() })
  })
  batch.delete(doc(playersCol(teamId), id))
  await batch.commit()
}

/** Roster entries not yet in the pool, matched by name so re-running the import never duplicates. */
export function missingFromPool(roster: RosterEntry[], existing: Player[]): RosterEntry[] {
  const have = new Set(existing.map((p) => fullName(p).toLowerCase()))
  return roster.filter((r) => !have.has(fullName(r).toLowerCase()))
}

export async function importRoster(teamId: string, entries: RosterEntry[]): Promise<void> {
  const batch = writeBatch(db)
  for (const r of entries) {
    const input: PlayerInput = {
      number: r.number,
      firstName: r.firstName,
      lastName: r.lastName,
      mainPosition: r.position,
      otherPositions: [],
      locked: false,
      captain: r.captain,
      active: true,
    }
    batch.set(doc(playersCol(teamId)), { ...input, createdAt: serverTimestamp(), updatedAt: serverTimestamp() })
  }
  await batch.commit()
}
