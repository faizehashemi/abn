import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { page, PageHead } from '../views/layout'
import { AchievementList, StarsBoard } from '../views/stars'
import { MILESTONE_KEYS, milestoneLabel } from '../lib/milestones'
import { latestAchievements, milestoneCounts, parseRange } from '../lib/achievements'
import { todayISO } from '../lib/util'

// Achievements: milestones cleared by students, counted per milestone for a chosen range,
// with the list of who cleared what under which teacher.

const app = new Hono<AppEnv>()

app.get('/', async (c) => {
  const today = todayISO(c.env.TIMEZONE)
  const range = parseRange({ range: c.req.query('range'), from: c.req.query('from'), to: c.req.query('to') }, today)
  const m = c.req.query('milestone')
  const milestone = m && MILESTONE_KEYS.has(m) ? m : null
  const keep = `range=${range.key}${range.key === 'custom' ? `&from=${range.from ?? ''}&to=${range.to ?? ''}` : ''}`
  const [counts, rows] = await Promise.all([milestoneCounts(c.env, range), latestAchievements(c.env, range, 200, milestone)])
  return page(c, 'Achievements',
    <>
      <PageHead title="Achievements" sub="Milestones cleared by our students, under the guidance of their teachers." />
      <StarsBoard counts={counts} range={range} base="/achievements" starHref={(k) => `/achievements?${keep}&milestone=${k}#list`} />
      <section class="card" id="list">
        <div class="card-head">
          <h2>{milestone ? milestoneLabel(milestone) : 'All achievements'} · {range.label}</h2>
          {milestone ? <a href={`/achievements?${keep}#list`}>Show all</a> : null}
        </div>
        <AchievementList rows={rows} />
      </section>
    </>,
  )
})

export default app
