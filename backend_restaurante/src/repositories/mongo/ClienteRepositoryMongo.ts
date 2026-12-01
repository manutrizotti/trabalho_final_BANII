import {
  colecao,
  COLLATION,
  comUnicidade,
  existe,
  num,
  proximoId,
  regex,
} from '../../db/mongo.js'
import { ErroDeNegocio } from '../../errors/ErroDeNegocio.js'
import { Cliente } from '../../models/Cliente.js'
import type {
  AtualizacaoCliente,
  ClienteRepository,
  FiltroClientes,
  NovoCliente,
} from '../ClienteRepository.js'

const MSG = { telefone: 'Já existe um cliente com esse telefone.' }

function paraModelo(l: any): Cliente {
  return new Cliente(String(l._id), l.nome_cliente, l.telefone)
}

export class ClienteRepositoryMongo implements ClienteRepository {
  async listar(filtro: FiltroClientes): Promise<Cliente[]> {
    const c = await colecao('cliente')
    const docs = await c
      .find(filtro.nome ? { nome_cliente: regex(filtro.nome) } : {})
      .sort({ nome_cliente: 1 })
      .collation(COLLATION)
      .toArray()
    return docs.map(paraModelo)
  }

  async buscarPorId(id: string): Promise<Cliente | null> {
    const c = await colecao('cliente')
    const doc = await c.findOne({ _id: num(id) })
    return doc ? paraModelo(doc) : null
  }

  async buscarPorTelefone(telefone: string): Promise<Cliente | null> {
    const c = await colecao('cliente')
    const doc = await c.findOne({ telefone })
    return doc ? paraModelo(doc) : null
  }

  async inserir(d: NovoCliente): Promise<Cliente> {
    const c = await colecao('cliente')
    const id = await proximoId('cliente')
    await comUnicidade(() => c.insertOne({ _id: id, nome_cliente: d.nome, telefone: d.telefone }), MSG)
    return (await this.buscarPorId(String(id)))!
  }

  // fn_atualizar_cliente: o telefone não pode pertencer a outro cliente
  async atualizar(id: string, d: AtualizacaoCliente): Promise<Cliente | null> {
    const c = await colecao('cliente')
    const n = num(id)
    if (await existe('cliente', { telefone: d.telefone, _id: { $ne: n } })) {
      throw new ErroDeNegocio(`O telefone ${d.telefone} já está cadastrado para outro cliente.`, 409)
    }
    await comUnicidade(
      () => c.updateOne({ _id: n }, { $set: { nome_cliente: d.nome, telefone: d.telefone } }),
      MSG,
    )
    return this.buscarPorId(id)
  }

  async temHistorico(id: string): Promise<boolean> {
    const n = num(id)
    return (await existe('pedido', { id_cliente: n })) || (await existe('reserva', { id_cliente: n }))
  }

  async excluir(id: string): Promise<void> {
    if (await this.temHistorico(id)) {
      throw new ErroDeNegocio('Não é possível excluir: o cliente possui histórico de pedidos ou reservas.', 409)
    }
    const c = await colecao('cliente')
    await c.deleteOne({ _id: num(id) })
  }
}
