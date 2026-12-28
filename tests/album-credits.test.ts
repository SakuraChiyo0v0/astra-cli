import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { corroboratedCredit, primaryCredit } from './legacy/music/verify-route.ts'
import type { Hit } from './legacy/music/platforms.ts'
import type { Track } from './legacy/music/netease.ts'

const { t, lists }: { t: Track; lists: Hit[][] } = JSON.parse(
  readFileSync(new URL('./fixtures/album-credits.json', import.meta.url), 'utf8'),
)

test('署名只含主唱时必须有多个目录佐证和相同专辑时长', () => {
  assert(corroboratedCredit(t,lists))
  assert(!corroboratedCredit(t,lists.slice(0,1)))
  assert(!corroboratedCredit(t,[lists[0]!,lists[1]!.concat(lists[1]!)]))
  assert(!corroboratedCredit({...t,durationMs:249000},lists))
  assert(primaryCredit(t,'外婆','周杰伦',244.52,'七里香'))
  assert(!primaryCredit(t,'外婆','张欣瑜',244,'七里香'))
  assert(!primaryCredit(t,'外婆','周杰伦',244,'Initial J'))
  assert(!primaryCredit(t,'外婆 (Live)','周杰伦',244,'七里香'))
  assert(!primaryCredit(t,'外婆','周杰伦',248,'七里香'))
})
