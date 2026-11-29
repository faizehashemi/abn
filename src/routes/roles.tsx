import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { page, PageHead, Empty } from '../views/layout'
import { requirePerm } from '../lib/auth'
import { PERMISSIONS, PERMISSION_KEYS } from '../lib/permissions'
import { back, str } from '../lib/util'

// Roles page (/admin/roles): bundles of permissions, and who holds them.
// Principal is fixed (everything). Section Head is held automatically by everyone named head of a
// section on the Sections page; its permissions are editable and always apply to their own sections.

const app = new Hono<AppEnv>()
app.use('*', requirePerm('roles.manage'))

type Role = { id: number; name: string; description: string | null; scope: 'all' | 'sections'; system: string | null }

const GROUPS = [...new Set(PERMISSIONS.map((p) => p.group))]

function PermChecks(props: { selected: Set<string>; disabled?: boolean }) {
  return (
    <div class="perm-groups">
      {GROUPS.map((g) => (
        <fieldset class="fieldset">
          <legend>{g}</legend>
          {PERMISSIONS.filter((p) => p.group === g).map((p) => (
            <label class="check">
              <input type="checkbox" name="perm" value={p.key} checked={props.disabled || props.selected.has(p.key)} disabled={props.disabled} />
              {' '}{p.label}{p.scoped ? null : <span class="muted small"> · school-wide</span>}
            </label>
          ))}
        </fieldset>
      ))}
    </div>
  )
}

function ScopeSelect(props: { value: string }) {
  return (
    <label class="inline-label">Applies to
      <select name="scope">
        <option value="all" selected={props.value === 'all'}>All teachers</option>
        <option value="sections" selected={props.value === 'sections'}>Only the sections the holder heads</option>
      </select>
    </label>
  )
}

app.get('/', async (c) => {
  const [roles, perms, members, heads, users] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT * FROM roles ORDER BY CASE system WHEN 'principal' THEN 0 WHEN 'section_head' THEN 1 ELSE 2 END, name`),
    c.env.DB.prepare('SELECT role_id, permission FROM role_permissions'),
    c.env.DB.prepare(`SELECT ur.role_id, u.id, u.full_name, u.its FROM user_roles ur JOIN users u ON u.id = ur.user_id ORDER BY u.full_name COLLATE NOCASE`),
    c.env.DB.prepare(`SELECT DISTINCT u.id, u.full_name, (SELECT GROUP_CONCAT(s.name, ', ') FROM section_heads x JOIN sections s ON s.id = x.section_id WHERE x.user_id = u.id) AS sections
                        FROM section_heads sh JOIN users u ON u.id = sh.user_id ORDER BY u.full_name COLLATE NOCASE`),
    c.env.DB.prepare(`SELECT id, full_name, its FROM users WHERE status = 'active' ORDER BY full_name COLLATE NOCASE`),
  ])
  const permsOf = (id: number) => new Set((perms.results as { role_id: number; permission: string }[]).filter((p) => p.role_id === id).map((p) => p.permission))
  const membersOf = (id: number) => (members.results as { role_id: number; id: number; full_name: string; its: string }[]).filter((m) => m.role_id === id)
  const allUsers = users.results as { id: number; full_name: string; its: string }[]

  return page(c, 'Roles',
    <>
      <PageHead title="Roles & permissions" sub="Give people roles such as Leave Approver or Merit Approver. A person can hold several roles; the widest one wins. Everyone can always use their own profile, attendance, points, leave, timetable and check-in." />
      {(roles.results as Role[]).map((r) => {
        const mine = membersOf(r.id)
        const isP = r.system === 'principal', isHead = r.system === 'section_head'
        return (
          <section class="card" id={`role-${r.id}`}>
            <div class="card-head">
              <h2>{r.name} {isP ? <span class="pill pill-approved">built in</span> : isHead ? <span class="pill pill-pending">automatic</span> : null}</h2>
              <span class="muted small">{isP ? 'Everything, everywhere' : r.scope === 'sections' ? 'Own sections only' : 'All teachers'}</span>
            </div>
            {r.description ? <p class="muted small">{r.description}</p> : null}

            <h3 class="small-h">Who holds it</h3>
            {isHead ? (
              (heads.results as any[]).length === 0 ? <Empty>No section heads yet. Set them on the <a href="/admin/sections">Sections</a> page.</Empty> : (
                <ul class="away-list">
                  {(heads.results as any[]).map((h) => <li><div class="grow"><a href={`/teachers/${h.id}`}>{h.full_name}</a></div><div class="muted small">{h.sections}</div></li>)}
                  <li class="muted small">Everyone set as Mas'ool / section head on the <a href="/admin/sections">Sections</a> page holds this role for the sections they head.</li>
                </ul>
              )
            ) : (
              <>
                {mine.length === 0 ? <p class="muted small">Nobody yet.</p> : (
                  <ul class="away-list">
                    {mine.map((m) => (
                      <li>
                        <div class="grow"><a href={`/teachers/${m.id}`}>{m.full_name}</a> <span class="muted small">ITS {m.its}</span></div>
                        {isP && mine.length < 2 ? <span class="muted small">last Principal</span> : (
                          <form method="post" action={`/admin/roles/${r.id}/members/${m.id}/remove`} data-confirm={`Remove ${m.full_name} from ${r.name}?`}>
                            <button class="btn btn-sm">Remove</button>
                          </form>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <form method="post" action={`/admin/roles/${r.id}/members`} class="filters">
                  <select name="user_id" required>
                    <option value="">Add a person…</option>
                    {allUsers.filter((u) => !mine.some((m) => m.id === u.id)).map((u) => <option value={String(u.id)}>{u.full_name} · {u.its}</option>)}
                  </select>
                  <button class="btn btn-sm">Add</button>
                </form>
              </>
            )}

            {isP ? null : (
              <details>
                <summary>Permissions ({permsOf(r.id).size})</summary>
                <form method="post" action={`/admin/roles/${r.id}`} class="stack">
                  {isHead ? null : (
                    <div class="grid-2">
                      <label>Name<input name="name" value={r.name} required maxlength={60} /></label>
                      <label>Description<input name="description" value={r.description ?? ''} maxlength={200} /></label>
                    </div>
                  )}
                  {isHead ? <p class="hint">Section heads' permissions always apply only to the sections they head.</p> : <ScopeSelect value={r.scope} />}
                  <PermChecks selected={permsOf(r.id)} />
                  <div class="row-actions">
                    <button class="btn btn-primary" type="submit">Save role</button>
                  </div>
                </form>
                {isHead ? null : (
                  <form method="post" action={`/admin/roles/${r.id}/delete`} data-confirm={`Delete the role "${r.name}"? ${mine.length} people lose its permissions.`} style="margin-top:8px">
                    <button class="btn btn-sm btn-demerit">Delete role</button>
                  </form>
                )}
              </details>
            )}
          </section>
        )
      })}

      <section class="card">
        <h2>New role</h2>
        <form method="post" action="/admin/roles/new" class="stack">
          <div class="grid-2">
            <label>Name<input name="name" required maxlength={60} placeholder="e.g. Leave Approver" /></label>
            <label>Description<input name="description" maxlength={200} /></label>
          </div>
          <ScopeSelect value="all" />
          <PermChecks selected={new Set()} />
          <div><button class="btn btn-primary" type="submit">Create role</button></div>
        </form>
      </section>
    </>,
  )
})

function readForm(body: Record<string, string | File | (string | File)[]>) {
  const perms = ([] as unknown[]).concat(body.perm ?? []).filter((p): p is string => typeof p === 'string' && PERMISSION_KEYS.has(p))
  return {
    name: str(body.name, 60),
    description: str(body.description, 200) || null,
    scope: body.scope === 'sections' ? 'sections' : 'all',
    perms: [...new Set(perms)],
  }
}

app.post('/new', async (c) => {
  const f = readForm(await c.req.parseBody({ all: true }))
  if (!f.name) return back(c, '/admin/roles', 'err', 'Give the role a name.')
  const clash = await c.env.DB.prepare('SELECT 1 FROM roles WHERE name = ? COLLATE NOCASE').bind(f.name).first()
  if (clash) return back(c, '/admin/roles', 'err', `A role named "${f.name}" already exists.`)
  const row = await c.env.DB.prepare('INSERT INTO roles (name, description, scope) VALUES (?, ?, ?) RETURNING id').bind(f.name, f.description, f.scope).first<{ id: number }>()
  if (f.perms.length) await c.env.DB.batch(f.perms.map((p) => c.env.DB.prepare('INSERT INTO role_permissions (role_id, permission) VALUES (?, ?)').bind(row!.id, p)))
  return back(c, `/admin/roles#role-${row!.id}`, 'ok', `Role "${f.name}" created. Add people to it below.`)
})

app.post('/:id', async (c) => {
  const role = await c.env.DB.prepare('SELECT * FROM roles WHERE id = ?').bind(Number(c.req.param('id'))).first<Role>()
  if (!role) return c.notFound()
  if (role.system === 'principal') return back(c, '/admin/roles', 'err', 'The Principal role always has every permission.')
  const f = readForm(await c.req.parseBody({ all: true }))
  const isHead = role.system === 'section_head'
  const name = isHead ? role.name : f.name || role.name
  if (!isHead && name.toLowerCase() !== role.name.toLowerCase()) {
    const clash = await c.env.DB.prepare('SELECT 1 FROM roles WHERE name = ? COLLATE NOCASE AND id != ?').bind(name, role.id).first()
    if (clash) return back(c, '/admin/roles', 'err', `A role named "${name}" already exists.`)
  }
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE roles SET name = ?, description = ?, scope = ? WHERE id = ?')
      .bind(name, isHead ? role.description : f.description, isHead ? 'sections' : f.scope, role.id),
    c.env.DB.prepare('DELETE FROM role_permissions WHERE role_id = ?').bind(role.id),
    ...f.perms.map((p) => c.env.DB.prepare('INSERT INTO role_permissions (role_id, permission) VALUES (?, ?)').bind(role.id, p)),
  ])
  return back(c, `/admin/roles#role-${role.id}`, 'ok', `Role "${name}" saved.`)
})

app.post('/:id/delete', async (c) => {
  const role = await c.env.DB.prepare('SELECT * FROM roles WHERE id = ?').bind(Number(c.req.param('id'))).first<Role>()
  if (!role) return c.notFound()
  if (role.system) return back(c, '/admin/roles', 'err', 'Built-in roles cannot be deleted.')
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM user_roles WHERE role_id = ?').bind(role.id),
    c.env.DB.prepare('DELETE FROM role_permissions WHERE role_id = ?').bind(role.id),
    c.env.DB.prepare('DELETE FROM roles WHERE id = ?').bind(role.id),
  ])
  return back(c, '/admin/roles', 'ok', `Role "${role.name}" deleted.`)
})

app.post('/:id/members', async (c) => {
  const role = await c.env.DB.prepare('SELECT * FROM roles WHERE id = ?').bind(Number(c.req.param('id'))).first<Role>()
  if (!role) return c.notFound()
  if (role.system === 'section_head') return back(c, '/admin/roles', 'err', "Section heads are set on the Sections page.")
  const body = await c.req.parseBody()
  const user = await c.env.DB.prepare(`SELECT id, full_name FROM users WHERE id = ? AND status = 'active'`).bind(Number(body.user_id)).first<{ id: number; full_name: string }>()
  if (!user) return back(c, '/admin/roles', 'err', 'Pick a person to add.')
  await c.env.DB.prepare('INSERT OR IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)').bind(user.id, role.id).run()
  return back(c, `/admin/roles#role-${role.id}`, 'ok', `${user.full_name} now holds "${role.name}".`)
})

app.post('/:id/members/:uid/remove', async (c) => {
  const role = await c.env.DB.prepare('SELECT * FROM roles WHERE id = ?').bind(Number(c.req.param('id'))).first<Role>()
  if (!role) return c.notFound()
  const uid = Number(c.req.param('uid'))
  if (role.system === 'principal') {
    const n = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE ur.role_id = ? AND u.status = 'active' AND u.id != ?`).bind(role.id, uid).first<{ n: number }>()
    if (!n?.n) return back(c, '/admin/roles', 'err', 'At least one active person must keep the Principal role.')
  }
  await c.env.DB.prepare('DELETE FROM user_roles WHERE user_id = ? AND role_id = ?').bind(uid, role.id).run()
  return back(c, `/admin/roles#role-${role.id}`, 'ok', `Removed from "${role.name}".`)
})

export default app
