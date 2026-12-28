/** 仅在临时测试构建中充当 JM 远程客户端。固定两章、同一张蓝色测试卡，不包含站点或账号。 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export function jmClient() {
  const root = process.env.ASTRA_DOMAIN_TEST
  if (!root || !existsSync(join(root, 'offline'))) throw new Error('测试目录不可用')
  const episodes = [1, 2].map((sort) => ({ id: '8200' + sort, sort, title: '测试卡' + sort }))
  return {
    async getAlbum(id) {
      return {
        id,
        seriesId: id,
        title: '图形测试',
        authors: ['测试'],
        tags: [],
        description: '',
        pageCount: 2,
        pubDate: null,
        episodes,
      }
    },
    async getScrambleId() {
      return '900000'
    },
    async getChapter(id) {
      appendFileSync(join(root, 'events'), 'jm-' + id + '\n')
      if (id === episodes[1].id && !existsSync(join(root, 'jm-retry'))) throw new Error('临时测试失败')
      return {
        ...episodes.find((row) => row.id === id),
        albumId: '82000',
        imageDomain: 'offline.invalid',
        images: ['001.png'],
        scrambleId: '900000',
      }
    },
    async downloadImageBytes() {
      return readFileSync(join(root, 'page.png'))
    },
  }
}

export function searchMainTag() {
  throw new Error('未声明的测试操作')
}
