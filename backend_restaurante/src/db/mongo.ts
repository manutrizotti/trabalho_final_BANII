import { MongoClient, type Collection, type Db } from 'mongodb'
import { ErroDeNegocio } from '../errors/ErroDeNegocio.js'

const URI = process.env.MONGO_URI ?? 'mongodb://localhost:27017'
const NOME_BANCO = process.env.MONGO_DB ?? 'Restaurante'

// ordenação por texto respeitando acentos do português e ignorando maiúsculas
export const COLLATION = { locale: 'pt', strength: 2 }

let cliente: MongoClient | null = null
let conexao: Promise<Db> | null = null

// Os índices únicos substituem UNIQUE / PRIMARY KEY do schema.sql.
// O índice parcial de pedido garante "no máximo 1 pedido aberto por mesa" mesmo sem transação.
async function criarIndices(db: Db) {
  await Promise.all([
    db.collection('cliente').createIndex({ telefone: 1 }, { unique: true }),
    db.collection('mesa').createIndex({ numero_mesa: 1 }, { unique: true }),
    db.collection('itens_cardapio').createIndex({ codigo_cardapio: 1 }, { unique: true }),
    db.collection('garcom').createIndex({ codigo_garcom: 1 }, { unique: true }),
    db.collection('garcom').createIndex({ cpf: 1 }, { unique: true }),
    db.collection('reserva').createIndex({ data_hora: 1 }),
    db.collection('reserva').createIndex({ id_mesas: 1 }),
    db.collection('reserva').createIndex({ id_cliente: 1 }),
    db.collection('pedido').createIndex({ id_cliente: 1 }),
    db.collection('pedido').createIndex({ id_reserva: 1 }),
    db.collection('pedido').createIndex({ id_garcom: 1 }),
    db.collection('pedido').createIndex({ data_hora_abertura: 1 }),
    db.collection('pedido').createIndex({ 'itens.id_item_pedido': 1 }),
    db.collection('pedido').createIndex({ 'itens.id_cardapio': 1 }),
    db.collection('pedido').createIndex(
      { id_mesa: 1 },
      { unique: true, partialFilterExpression: { status_pedido: 'aberto', id_mesa: { $type: 'number' } } },
    ),
  ])
}

// Conexão única e preguiçosa: os repositórios chamam `colecao()` e a primeira chamada conecta.
// Se quiser falhar cedo, chame `await conectarMongo()` ao subir o servidor.
export function conectarMongo(): Promise<Db> {
  if (!conexao) {
    conexao = (async () => {
      cliente = new MongoClient(URI)
      await cliente.connect()
      const db = cliente.db(NOME_BANCO)
      await criarIndices(db)
      return db
    })()
    conexao.catch(() => {
      conexao = null
    })
  }
  return conexao
}

export async function desconectarMongo(): Promise<void> {
  await cliente?.close()
  cliente = null
  conexao = null
}

export async function colecao(nome: string): Promise<Collection<any>> {
  return (await conectarMongo()).collection<any>(nome)
}

// Substitui o SERIAL do Postgres: um contador por coleção, incrementado de forma atômica.
// Assim os ids continuam numéricos e sequenciais, e o resto do projeto (String(id)) não muda.
export async function proximoId(nome: string): Promise<number> {
  const c = await colecao('contadores')
  const r: any = await c.findOneAndUpdate(
    { _id: nome },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after' },
  )
  return (r.value ?? r).seq // v5 do driver devolve { value }, v6 devolve o documento
}

export async function existe(nomeColecao: string, filtro: object): Promise<boolean> {
  const c = await colecao(nomeColecao)
  return (await c.countDocuments(filtro, { limit: 1 })) > 0
}

// Converte o erro de índice único do Mongo (11000) numa mensagem de negócio.
export async function comUnicidade<T>(
  operacao: () => Promise<T>,
  mensagens: Record<string, string> = {},
): Promise<T> {
  try {
    return await operacao()
  } catch (e: any) {
    if (e?.code === 11000) {
      const campo = Object.keys(e.keyPattern ?? {})[0]
      throw new ErroDeNegocio(mensagens[campo] ?? 'Já existe um registro com esse valor.', 409)
    }
    throw e
  }
}

export const num = (v: unknown): number | null =>
  v === null || v === undefined || v === '' ? null : Number(v)

export const escapar = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// equivalente ao ILIKE '%texto%'
export const regex = (t: string) => ({ $regex: escapar(t), $options: 'i' })

export const arredondar = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100

// ---- datas: o Postgres usava TIMESTAMP sem fuso; aqui guardamos Date e formatamos no horário local ----
const dois = (n: number) => String(n).padStart(2, '0')

export function formatarData(d: Date): string {
  return `${d.getFullYear()}-${dois(d.getMonth() + 1)}-${dois(d.getDate())}`
}

export function formatarDataHora(d: Date): string {
  return `${formatarData(d)} ${dois(d.getHours())}:${dois(d.getMinutes())}:${dois(d.getSeconds())}`
}

// aceita 'YYYY-MM-DD', 'YYYY-MM-DD HH:mm:ss' e 'YYYY-MM-DDTHH:mm:ss' (tudo como horário local)
export function lerDataHora(s: string | Date): Date {
  if (s instanceof Date) return s
  let t = s.trim().replace(' ', 'T')
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) t += 'T00:00:00'
  const d = new Date(t)
  if (isNaN(d.getTime())) throw new ErroDeNegocio(`Data/hora inválida: ${s}`)
  return d
}
