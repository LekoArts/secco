import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { basename, dirname, join } from 'pathe'
import { describe, expect, it } from 'vitest'

const skillDir = join(dirname(fileURLToPath(import.meta.url)), '../../skills/secco')
const skillMd = readFileSync(join(skillDir, 'SKILL.md'), 'utf8')
const [, frontmatter = '', body = ''] = skillMd.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/) ?? []
const field = (key: string) => frontmatter.match(new RegExp(`^${key}: (.*)$`, 'm'))?.[1]?.trim() ?? ''

const markdownFiles = ['SKILL.md', 'reference.md'].map(file => ({
  file,
  content: readFileSync(join(skillDir, file), 'utf8'),
}))

describe('skills/secco', () => {
  it('has a valid name matching its directory', () => {
    expect(field('name')).toMatch(/^[a-z0-9-]{1,64}$/)
    expect(field('name')).toBe(basename(skillDir))
  })

  it('has a usable description', () => {
    const description = field('description')
    expect(description.length).toBeGreaterThan(0)
    expect(description.length).toBeLessThanOrEqual(1024)
    expect(description).not.toMatch(/[<>]/)
  })

  it('keeps the body under 500 lines', () => {
    expect(body.split('\n').length).toBeLessThan(500)
  })

  it('only links to files that exist', () => {
    for (const { file, content } of markdownFiles) {
      for (const [, target] of content.matchAll(/\]\(([^)#]+)\)/g)) {
        if (/^[a-z]+:/i.test(target!))
          continue
        expect(existsSync(join(skillDir, target!)), `${file} links to ${target}`).toBe(true)
      }
    }
  })

  it('only mentions flags the CLI defines', () => {
    const cli = readFileSync(join(skillDir, '../../src/cli.ts'), 'utf8')
    const captures = (pattern: RegExp) => Array.from(cli.matchAll(pattern), m => m[1])
    const defined = new Set([
      ...captures(/\.option\('([a-z-]+)'/g),
      ...captures(/^\s+([a-z-]+): \{\n\s+type:/gm),
      ...captures(/\.alias\('([a-z-]+)'/g),
    ])

    for (const { file, content } of markdownFiles) {
      for (const [, flag] of content.matchAll(/(?<![\w-])--([a-z][a-z-]*)/g))
        expect(defined.has(flag), `${file} mentions unknown flag --${flag}`).toBe(true)
    }
  })
})
