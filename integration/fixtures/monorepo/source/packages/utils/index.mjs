import { greet } from 'secco-fixture-core'

export const greetAll = names => names.map(greet).join(' ')
