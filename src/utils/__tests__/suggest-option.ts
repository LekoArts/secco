import { getUnknownArguments, suggestOption } from '../suggest-option'

const knownOptions = [
  'help',
  'h',
  'version',
  'v',
  'verbose',
  'force-verdaccio',
  'f',
  'scan-once',
  's',
]

describe('getUnknownArguments', () => {
  it('should deduplicate the camelCase twins yargs reports', () => {
    expect(getUnknownArguments('Unknown arguments: scan-onc, scanOnc')).toEqual(['scan-onc'])
  })

  it('should handle single and multiple arguments', () => {
    expect(getUnknownArguments('Unknown argument: bogus')).toEqual(['bogus'])
    expect(getUnknownArguments('Unknown arguments: bogus, x')).toEqual(['bogus', 'x'])
  })

  it('should keep single-letter flags as they are', () => {
    expect(getUnknownArguments('Unknown argument: X')).toEqual(['X'])
  })

  it('should ignore other validation messages', () => {
    expect(getUnknownArguments('Not enough arguments')).toEqual([])
  })
})

describe('suggestOption', () => {
  it('should suggest close long options', () => {
    expect(suggestOption('scan-onc', knownOptions)).toBe('--scan-once')
    expect(suggestOption('force-verdacio', knownOptions)).toBe('--force-verdaccio')
    expect(suggestOption('verbos', knownOptions)).toBe('--verbose')
  })

  it('should suggest an option the unknown one is a prefix of', () => {
    expect(suggestOption('scan', knownOptions)).toBe('--scan-once')
  })

  it('should not suggest anything for unrelated input', () => {
    expect(suggestOption('bogus', knownOptions)).toBeUndefined()
    expect(suggestOption('x', knownOptions)).toBeUndefined()
  })
})
