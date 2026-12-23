import type { LeaveRow, PointRow, Section, User, Wing } from '../types'
import { ATTENDANCE, ATT_CODE, ATT_LABEL, daysInMonth, fmtDate, fmtMonth, shiftMonth, weekdayMon0 } from '../lib/util'
import { byWing, type AttendanceTotals } from '../lib/queries'
import { Empty, StatusPill } from './layout'

// ---------- score cards ----------

export function ScoreCards(props: { merits: number; demerits: number; score: number; rank?: number | null; of?: number }) {
  return (
    <div class="stats">
      <div class="stat stat-merit"><span class="stat-label">Total Merits</span><span class="stat-value">+{props.merits}</span></div>
      <div class="stat stat-demerit"><span class="stat-label">Total Demerits</span><span class="stat-value">−{props.demerits}</span></div>
      <div class="stat stat-score"><span class="stat-label">Final Score</span><span class="stat-value">{props.score}</span></div>
      {props.rank != null ? (
        <div class="stat"><span class="stat-label">Leaderboard Rank</span><span class="stat-value">#{props.rank}<small> / {props.of}</small></span></div>
      ) : null}
    </div>
  )
}

// ---------- merit / demerit history ----------

export function pointSentence(p: PointRow, you: boolean): string {
  const n = `${p.points} ${p.kind === 'merit' ? 'Merit' : 'Demerit'}${p.points === 1 ? '' : 's'}`
  return `${you ? 'You got' : 'Received'} ${n} on ${fmtDate(p.event_date)} for ${p.reason}`
}

export function PointsTable(props: { rows: PointRow[]; showStatus?: boolean; showRequester?: boolean; you?: boolean; deleteUrl?: (p: PointRow) => string | null }) {
  if (props.rows.length === 0) return <Empty>No merit or demerit entries yet.</Empty>
  return (
    <ul class="points-list">
      {props.rows.map((p) => (
        <li class={`point point-${p.kind}`}>
          <span class={`point-amount ${p.kind}`}>{p.kind === 'merit' ? '+' : '−'}{p.points}</span>
          <div class="point-body">
            <div>{pointSentence(p, !!props.you)}</div>
            <div class="muted small">
              {props.showRequester && p.requester_name ? <>Given by {p.requester_name} · </> : null}
              Recorded {fmtDate(p.created_at)}
              {p.review_note ? <> · Note: {p.review_note}</> : null}
            </div>
          </div>
          {props.showStatus ? <StatusPill status={p.status} /> : null}
          {props.deleteUrl?.(p) ? (
            <form method="post" action={props.deleteUrl(p)!} class="point-delete"
              data-confirm={`Delete this ${p.kind} (${p.kind === 'merit' ? '+' : '−'}${p.points}, ${p.reason})? ${p.status === 'approved' ? 'The score changes at once. ' : ''}This cannot be undone.`}>
              <button class="btn btn-sm linklike" title="Delete this entry">Delete</button>
            </form>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

// ---------- attendance calendar ----------


export function AttendanceCalendar(props: { month: string; records: Record<string, string>; baseUrl: string; today: string }) {
  const { month, records } = props
  const days = daysInMonth(month)
  const lead = weekdayMon0(`${month}-01`)
  const cells: (number | null)[] = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)]
  while (cells.length % 7) cells.push(null)
  const sep = props.baseUrl.includes('?') ? '&' : '?'
  return (
    <div class="calendar-wrap">
      <div class="cal-nav">
        <a class="btn btn-sm" href={`${props.baseUrl}${sep}month=${shiftMonth(month, -1)}`}>‹ Prev</a>
        <strong>{fmtMonth(month)}</strong>
        <a class="btn btn-sm" href={`${props.baseUrl}${sep}month=${shiftMonth(month, 1)}`}>Next ›</a>
      </div>
      <div class="calendar">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div class="cal-h">{d}</div>)}
        {cells.map((d) => {
          if (d == null) return <div class="cal-cell cal-empty"></div>
          const iso = `${month}-${String(d).padStart(2, '0')}`
          const st = records[iso]
          return (
            <div class={`cal-cell${st ? ` cal-${st}` : ''}${iso === props.today ? ' cal-today' : ''}`} title={st ? `${fmtDate(iso)}: ${ATT_LABEL[st]}` : fmtDate(iso)}>
              <span class="cal-day">{d}</span>
              {st ? <span class="cal-status">{ATT_CODE[st]}</span> : null}
            </div>
          )
        })}
      </div>
      <div class="legend">
        {ATTENDANCE.map((a) => <span><i class={`dot dot-${a.status}`}></i>{a.code === a.label ? a.code : `${a.code} · ${a.label}`}</span>)}
      </div>
    </div>
  )
}

export function AttendanceSummary(props: AttendanceTotals & { label?: string }) {
  return (
    <div class="stats stats-sm stats-att">
      {ATTENDANCE.map((a, i) => (
        <div class={`stat stat-${a.status}`}>
          <span class="stat-label">{a.code === a.label ? a.code : `${a.label} (${a.code})`}{i === 0 && props.label ? ` · ${props.label}` : ''}</span>
          <span class="stat-value">{props[a.status]}</span>
        </div>
      ))}
    </div>
  )
}

export function attendanceSentence(records: Record<string, string>): string {
  const byStatus = (s: string) => Object.keys(records).filter((d) => records[d] === s).sort()
  const parts: string[] = []
  const absent = byStatus('absent')
  const cl = byStatus('casual_leave')
  const ea = byStatus('eval_absent')
  if (absent.length) parts.push(`You were absent on ${absent.map(fmtDate).join(', ')}.`)
  if (cl.length) parts.push(`Casual leave on ${cl.map(fmtDate).join(', ')}.`)
  if (ea.length) parts.push(`Evaluation absent on ${ea.map(fmtDate).join(', ')}.`)
  const hc = byStatus('half_cl'), u = byStatus('u')
  if (hc.length) parts.push(`Half CL on ${hc.map(fmtDate).join(', ')}.`)
  if (u.length) parts.push(`Uzur on ${u.map(fmtDate).join(', ')}.`)
  const present = byStatus('present').length
  parts.push(`Total present this month: ${present} day${present === 1 ? '' : 's'}.`)
  return parts.join(' ')
}

// ---------- leave ----------

export const LEAVE_LABEL: Record<string, string> = { casual_leave: 'Casual Leave (CL)', eval_absent: 'Evaluation Absent (EA)' }

export function leaveDates(l: Pick<LeaveRow, 'start_date' | 'end_date'>): string {
  return l.start_date === l.end_date ? fmtDate(l.start_date) : `${fmtDate(l.start_date)} – ${fmtDate(l.end_date)}`
}

/** "Who's away" list: approved leave overlapping a period. */
/** Approved leave. With names=false (ordinary staff) only counts are shown, not who. */
export function AwayList(props: { rows: LeaveRow[]; today: string; empty: string; names?: boolean }) {
  if (!props.rows.length) return <Empty>{props.empty}</Empty>
  if (props.names === false) {
    const people = (rows: LeaveRow[]) => new Set(rows.map((l) => l.teacher_id)).size
    const now = people(props.rows.filter((l) => l.start_date <= props.today && l.end_date >= props.today))
    const all = people(props.rows)
    const t = (n: number) => `${n} teacher${n === 1 ? '' : 's'}`
    return (
      <div class="away-count">
        <div><span class="away-num">{now}</span><span class="muted small">on leave today</span></div>
        <div><span class="away-num">{all}</span><span class="muted small">on leave in this period</span></div>
        <p class="hint">{t(all)} on approved leave. Names are visible to the Principal and section heads.</p>
      </div>
    )
  }
  return (
    <ul class="away-list">
      {props.rows.map((l) => {
        const now = l.start_date <= props.today && l.end_date >= props.today
        return (
          <li class={now ? 'away-now' : ''}>
            <span class={`code-chip code-${l.kind}`}>{ATT_CODE[l.kind]}</span>
            <div class="grow">
              <b>{l.teacher_name}</b>{l.section_name ? <span class="muted small"> · {l.section_name}</span> : null}
              <div class="muted small">{leaveDates(l)}{now ? ' · away today' : ''}</div>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

// ---------- section picker (multiple sections per teacher) ----------

/** Section label with its classes, e.g. "Junior (Nursery – 2nd)". */
export function sectionLabel(s: Pick<Section, 'name' | 'grades'>): string {
  return s.grades ? `${s.name} (${s.grades})` : s.name
}

/** Tick boxes grouped by wing. Sections in wings still "in development" are not offered unless already ticked. */
export function SectionChecks(props: { sections: Section[]; selected: number[]; name?: string }) {
  const groups = byWing(props.sections)
    .map((g) => ({ ...g, sections: g.sections.filter((s) => g.active || props.selected.includes(s.id)) }))
    .filter((g) => g.sections.length)
  if (!groups.length) return <p class="hint">No sections yet. The Principal adds them under Sections.</p>
  return (
    <div class="wing-checks">
      {groups.map((g) => (
        <div>
          {groups.length > 1 || g.wing !== 'Other' ? <div class="wing-label">{g.wing}</div> : null}
          <div class="check-grid">
            {g.sections.map((s) => (
              <label class="check">
                <input type="checkbox" name={props.name ?? 'section_ids'} value={String(s.id)} checked={props.selected.includes(s.id)} /> {sectionLabel(s)}
              </label>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

/** Filter dropdown: "All sections", then per wing an "All <wing>" option and its sections. Values: "", "w<id>", "<id>". */
export function SectionSelect(props: { sections: Section[]; value: string | null | undefined; allLabel?: string; name?: string; autoSubmit?: boolean }) {
  const v = props.value ?? ''
  return (
    <select name={props.name ?? 'section'} onchange={props.autoSubmit ? 'this.form.submit()' : undefined}>
      <option value="">{props.allLabel ?? 'All sections'}</option>
      {byWing(props.sections).map((g) => (
        <optgroup label={g.wing}>
          {g.wingId != null ? <option value={`w${g.wingId}`} selected={v === `w${g.wingId}`}>All of {g.wing}</option> : null}
          {g.sections.map((s) => <option value={String(s.id)} selected={v === String(s.id)}>{sectionLabel(s)}</option>)}
        </optgroup>
      ))}
    </select>
  )
}

// ---------- profile form ----------

/** Tadreeb ul Huffaz training checkbox (join form, onboarding, profile). */
export function TadreebCheck(props: { checked: boolean }) {
  return (
    <label class="check span-2 tadreeb">
      <input type="checkbox" name="tadreeb" value="1" checked={props.checked} />
      <span><b>I have completed Tadreeb ul Huffaz training</b>
        <span class="hint"> · Leave unticked if not yet. You can change this later in your Profile.</span></span>
    </label>
  )
}

export type ProfileMode = 'complete' | 'self' | 'admin'

export function ProfileForm(props: { user: User; sections: Section[]; mode: ProfileMode; action: string; errors?: string[] }) {
  const u = props.user
  const lockCore = props.mode === 'self' // name, section, DOJ are locked for teachers after onboarding
  return (
    <form method="post" action={props.action} enctype="multipart/form-data" class="card form-grid">
      {props.errors && props.errors.length ? (
        <div class="flash flash-err span-2">
          {props.errors.map((e) => <div>{e}</div>)}
        </div>
      ) : null}

      <div class="span-2 photo-row">
        {u.photo_key ? <img class="avatar avatar-lg" src={`/photo/${u.id}?v=${encodeURIComponent(u.photo_key)}`} alt="" /> : <span class="avatar avatar-lg avatar-initials">?</span>}
        <label>
          Photo <span class="hint">optional</span>
          <input type="file" name="photo" accept="image/jpeg,image/png,image/webp" />
          <span class="hint">JPG / PNG / WebP. A clear passport-style photo — it is resized automatically. You can add it later.</span>
        </label>
      </div>

      <label>
        Full Name <span class="req">*</span>
        <input name="full_name" required maxlength={100} value={u.full_name} readonly={lockCore} />
      </label>
      <label>
        ITS Number
        {props.mode === 'admin'
          ? <input name="its" required pattern="\d{8}" maxlength={8} value={u.its} />
          : <input value={u.its} readonly disabled />}
      </label>
      <label>
        Contact Number <span class="req">*</span>
        <input name="phone" type="tel" required pattern="[0-9+\- ]{10,15}" value={u.phone ?? ''} placeholder="10-digit mobile" />
      </label>
      <label>
        Email <span class="req">*</span>
        <input name="email" type="email" required maxlength={120} value={u.email ?? ''} />
      </label>
      {props.mode === 'admin' ? (
        <fieldset class="span-2 fieldset">
          <input type="hidden" name="sections_present" value="1" />
          <legend>Section(s) / Department <span class="hint">tick every section they teach in</span></legend>
          <SectionChecks sections={props.sections} selected={u.section_ids} />
        </fieldset>
      ) : props.mode === 'self' ? (
        <label>
          Section(s) / Department
          <input value={u.section_name ?? 'Assigned by the Principal'} readonly disabled />
        </label>
      ) : null}
      <label>
        Date of Joining <span class="req">*</span>
        <input name="date_of_joining" type="date" required value={u.date_of_joining ?? ''} readonly={lockCore} />
      </label>
      <label>
        Qualification <span class="req">*</span>
        <input name="qualification" required maxlength={200} value={u.qualification ?? ''} placeholder="e.g. M.Sc. B.Ed." />
      </label>
      <label>
        Designation
        <input name="designation" maxlength={100} value={u.designation ?? ''} placeholder="e.g. PGT Physics" />
      </label>
      <label class="span-2">
        Subjects Taught
        <input name="subjects" maxlength={200} value={u.subjects ?? ''} placeholder="e.g. Physics, Mathematics" />
      </label>
      <TadreebCheck checked={!!u.tadreeb} />
      <label class="span-2">
        Address <span class="req">*</span>
        <textarea name="address" required rows={3} maxlength={500}>{u.address ?? ''}</textarea>
      </label>
      <div class="span-2">
        <button class="btn btn-primary" type="submit">{props.mode === 'complete' ? 'Complete Profile' : 'Save changes'}</button>
      </div>
    </form>
  )
}

// ---------- role picker (teacher / two head levels / principal) ----------

/** <option>s for a role <select>. Head levels are labelled with each wing's titles, e.g. "Mas'ool Awwal / Section Head". */
export function RoleOptions(props: { wings: Wing[]; selected?: string; principal?: boolean }) {
  const titles = (key: 'head_title' | 'deputy_title') => [...new Set(props.wings.map((w) => w[key]))].join(' / ')
  const sel = props.selected ?? 'teacher'
  return (
    <>
      <option value="teacher" selected={sel === 'teacher'}>Teacher</option>
      <option value="head" selected={sel === 'head'}>1st in charge · {titles('head_title') || 'Section Head'}</option>
      <option value="head2" selected={sel === 'head2'}>2nd in charge · {titles('deputy_title') || 'Deputy Section Head'}</option>
      {props.principal ? <option value="coordinator" selected={sel === 'coordinator'}>Principal (full access)</option> : null}
    </>
  )
}
