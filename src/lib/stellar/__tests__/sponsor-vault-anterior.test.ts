import { Account, Address, Contract, Horizon, Keypair, Networks, StrKey, TransactionBuilder, nativeToScVal, xdr } from '@stellar/stellar-sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

const contractId = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n))
const ACTUAL = contractId(1)
const ANTERIOR = contractId(2)
const OTRO = contractId(3)
const user = Keypair.random()
const otra = Keypair.random().publicKey()

const units = (n: bigint) => nativeToScVal(n, { type: 'i128' })
const lista = (n: bigint) => xdr.ScVal.scvVec([units(n)])
const cuenta = (g: string) => new Address(g).toScVal()

function firmada(contract: string, fn: string, ...args: xdr.ScVal[]): string {
  const tx = new TransactionBuilder(new Account(user.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(new Contract(contract).call(fn, ...args))
    .setTimeout(60)
    .build()
  tx.sign(user)
  return tx.toXDR()
}
const retiro = (contract: string, from = user.publicKey()) =>
  firmada(contract, 'withdraw', units(10n), lista(9n), cuenta(from))

async function enviar(xdrFirmado: string) {
  const { submitFeeBumped } = await import('@/lib/stellar/sponsor')
  return submitFeeBumped(xdrFirmado, user.publicKey())
}

describe('sponsor y vault anterior', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK', 'testnet')
    vi.stubEnv('STELLAR_SPONSOR_SECRET', Keypair.random().secret())
    vi.stubEnv('SEYF_BETA_ALLOWLIST', '*')
    vi.stubEnv('NEXT_PUBLIC_DEFINDEX_VAULT_USDC', ACTUAL)
    vi.stubEnv('DEFINDEX_VAULT_USDC_ANTERIOR', ANTERIOR)
    vi.spyOn(Horizon.Server.prototype, 'submitTransaction').mockResolvedValue({ hash: 'h', successful: true } as never)
  })

  it('paga el retiro propio', async () => {
    await expect(enviar(retiro(ANTERIOR))).resolves.toEqual({ hash: 'h', successful: true })
  })

  it('no paga depósitos ni otras funciones', async () => {
    const deposito = firmada(ANTERIOR, 'deposit', lista(10n), lista(9n), cuenta(user.publicKey()), xdr.ScVal.scvBool(true))
    await expect(enviar(deposito)).rejects.toThrow('no paga llamadas a ese contrato')
    const envio = firmada(ANTERIOR, 'transfer', cuenta(user.publicKey()), cuenta(otra), units(10n))
    await expect(enviar(envio)).rejects.toThrow('no paga llamadas a ese contrato')
  })

  it('no paga el retiro a nombre de otra cuenta ni de otro contrato', async () => {
    await expect(enviar(retiro(ANTERIOR, otra))).rejects.toThrow('no paga llamadas a ese contrato')
    await expect(enviar(retiro(OTRO))).rejects.toThrow('no paga llamadas a ese contrato')
  })

  it('sin la variable no paga nada de ese vault', async () => {
    vi.stubEnv('DEFINDEX_VAULT_USDC_ANTERIOR', '')
    await expect(enviar(retiro(ANTERIOR))).rejects.toThrow('no paga llamadas a ese contrato')
  })

  it('el vault vigente sigue igual', async () => {
    const deposito = firmada(ACTUAL, 'deposit', lista(10n), lista(9n), cuenta(user.publicKey()), xdr.ScVal.scvBool(true))
    await expect(enviar(deposito)).resolves.toMatchObject({ successful: true })
  })
})
