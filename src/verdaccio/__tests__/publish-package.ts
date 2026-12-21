import type { PublishPackageArgs } from '..'
import { adjustPackageJson } from '../../utils/adjust-package-json'
import { promisifiedSpawn } from '../../utils/promisified-spawn'
import { publishPackage } from '../publish-package'

vi.mock('../../utils/adjust-package-json', () => ({
  adjustPackageJson: vi.fn(),
}))
vi.mock('../../utils/file', () => ({
  getSourcePackageJsonPath: (packageName: string) => packageName === 'missing'
    ? undefined
    : `/source/${packageName}/package.json`,
}))
vi.mock('../../utils/promisified-spawn', () => ({
  promisifiedSpawn: vi.fn(),
}))
vi.mock('../../utils/logger', () => ({
  logger: {
    log: vi.fn(),
  },
}))

const revertAdjustPackageJson = vi.fn()
const args = { packageName: 'a' } as PublishPackageArgs

describe('publishPackage', () => {
  beforeEach(() => {
    vi.mocked(adjustPackageJson).mockReturnValue({ newPackageVersion: '1.0.0-secco-1', revertAdjustPackageJson })
    revertAdjustPackageJson.mockClear()
  })

  it('should return the new version and restore the package.json', async () => {
    vi.mocked(promisifiedSpawn).mockResolvedValueOnce({} as Awaited<ReturnType<typeof promisifiedSpawn>>)

    await expect(publishPackage(args)).resolves.toBe('1.0.0-secco-1')
    expect(revertAdjustPackageJson).toHaveBeenCalledTimes(1)
  })

  it('should throw instead of exiting when npm publish fails, and still restore the package.json', async () => {
    const cause = new Error('npm ERR! 401')
    vi.mocked(promisifiedSpawn).mockRejectedValueOnce(cause)

    await expect(publishPackage(args)).rejects.toMatchObject({
      message: 'Failed to publish `a@1.0.0-secco-1` to local registry',
      cause,
    })
    expect(revertAdjustPackageJson).toHaveBeenCalledTimes(1)
  })

  it('should throw when the package.json is missing', async () => {
    await expect(publishPackage({ ...args, packageName: 'missing' })).rejects.toThrow('Couldn\'t find package.json for missing during publishing')
    expect(adjustPackageJson).not.toHaveBeenCalledWith(expect.objectContaining({ packageName: 'missing' }))
  })
})
