import { useState } from 'react'
import { Sheet } from '../components/Sheet'
import { useI18n } from '../i18n'
import { POSITIONS, duplicateNumbers, fullName, type Player, type Position } from '../players/model'
import { whenSaved } from '../lib/online'
import { eventPlayer } from './model'
import { saveNumbers } from './store'
import { useTeam } from '../teams/TeamProvider'

type Props = {
  tournamentId: string
  squad: string[]
  numbers: Record<string, number>
  players: Player[]
  /** Positions used in this event only. */
  positions: Record<string, Position>
  onClose: () => void
}

function withoutIds(numbers: Record<string, number>, ids: string[]): Record<string, number> {
  const drop = new Set(ids)
  return Object.fromEntries(Object.entries(numbers).filter(([id]) => !drop.has(id)))
}

/** Edit the numbers squad players wear in this tournament only. */
export function NumbersEditor({ tournamentId, squad, numbers, positions, players, onClose }: Props) {
  const { t } = useI18n()
  const { teamId } = useTeam()
  const picked = players.filter((p) => squad.includes(p.id)).map((p) => eventPlayer({ positions }, p))
  // Number text per player as typed; only differences from the pool number are saved.
  const [numberText, setNumberText] = useState<Record<string, string>>(() =>
    Object.fromEntries(picked.map((p) => [p.id, String(numbers[p.id] ?? p.number ?? '')])),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const parsed = (id: string): number | null => {
    const s = numberText[id]?.trim() ?? ''
    return /^\d{1,3}$/.test(s) ? Number(s) : null
  }
  const clashes = duplicateNumbers(picked.map((p) => parsed(p.id)))

  async function onSave() {
    // A typo such as "1a" would otherwise quietly fall back to the player's usual number.
    if (picked.some((p) => (numberText[p.id]?.trim() ?? '') !== '' && parsed(p.id) === null)) {
      setError(t('player.error.number'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const overrides: Record<string, number> = {}
      for (const p of picked) {
        const n = parsed(p.id)
        if (n !== null && n !== p.number) overrides[p.id] = n
      }
      await whenSaved(
        // Only this selection's players are edited here; numbers set for players in other versions stay.
        saveNumbers(teamId, tournamentId, { ...withoutIds(numbers, picked.map((p) => p.id)), ...overrides }),
      )
      onClose()
    } catch (e) {
      setError(t('app.error', { message: (e as Error).message }))
      setBusy(false)
    }
  }

  return (
    <Sheet title={t('squad.numbersTitle')} onClose={onClose}>
      <p className="muted small">{t('squad.numberHelp')}</p>
      {[...clashes].map((n) => (
        <p key={n} className="notice warn-notice small">
          {t('squad.numberClash', { number: n })}
        </p>
      ))}
      {POSITIONS.map((pos) => {
        const group = picked.filter((p) => p.mainPosition === pos)
        if (group.length === 0) return null
        return (
          <section key={pos} className="stack-tight">
            <h3 className={`group-title pos-${pos}`}>{t(`slot.${pos}`)}</h3>
            <ul className="check-list">
              {group.map((p) => {
                const n = parsed(p.id)
                const clash = n !== null && clashes.has(n)
                return (
                  <li key={p.id} className="check-row">
                    <span className="grow">{fullName(p)}</span>
                    <input
                      className={`squad-number ${clash ? 'clash' : ''} ${n !== p.number ? 'changed' : ''}`}
                      inputMode="numeric"
                      pattern="[0-9]*"
                      aria-label={t('squad.tournamentNumber')}
                      title={t('squad.tournamentNumber')}
                      value={numberText[p.id] ?? ''}
                      onChange={(e) => setNumberText((m) => ({ ...m, [p.id]: e.target.value }))}
                    />
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
      {error && <p className="error">{error}</p>}
      <div className="sheet-actions sticky-actions">
        <button type="button" className="btn" onClick={onClose}>
          {t('tournament.cancel')}
        </button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void onSave()}>
          {t('squad.saveNumbers')}
        </button>
      </div>
    </Sheet>
  )
}
