import {
  colecao,
  COLLATION,
  comUnicidade,
  existe,
  formatarData,
  num,
  proximoId,
  regex,
} from '../../db/mongo.js'
import { ErroDeNegocio } from '../../errors/ErroDeNegocio.js'
import { Garcom } from '../../models/Garcom.js'
import type {
  AtualizacaoGarcom,
  FiltroGarcons,
  GarcomRepository,
  NovoGarcom,
} from '../GarcomRepository.js'

const MSG = {
  codigo_garcom: 'Já existe um garçom com esse código.',
  cpf: 'Já existe um garçom com esse CPF.',
}

function paraModelo(l: any): Garcom {
  return new Garcom(
    String(l._id),
    l.codigo_garcom,
    l.cpf,
    l.nome,
    formatarData(l.data_admissao),
    Number(l.percentual_comissao ?? 0),
    l.status,
  )
}

export class GarcomRepositoryMongo implements GarcomRepository {
  async listar(filtro: FiltroGarcons): Promise<Garcom[]> {
    const c = await colecao('garcom')
    const f: any = {}
    if (filtro.status) f.status = filtro.status
    if (filtro.nome) f.nome = regex(filtro.nome)
    const docs = await c.find(f).sort({ nome: 1 }).collation(COLLATION).toArray()
    return docs.map(paraModelo)
  }

  async buscarPorId(id: string): Promise<Garcom | null> {
    const c = await colecao('garcom')
    const doc = await c.findOne({ _id: num(id) })
    return doc ? paraModelo(doc) : null
  }

  async buscarPorCodigo(codigo: string): Promise<Garcom | null> {
    const c = await colecao('garcom')
    const doc = await c.findOne({ codigo_garcom: codigo })
    return doc ? paraModelo(doc) : null
  }

  async buscarPorCpf(cpf: string): Promise<Garcom | null> {
    const c = await colecao('garcom')
    const doc = await c.findOne({ cpf })
    return doc ? paraModelo(doc) : null
  }

  // a data de admissão é a de hoje (mesmo padrão do DEFAULT CURRENT_DATE)
  async inserir(d: NovoGarcom): Promise<Garcom> {
    const c = await colecao('garcom')
    const id = await proximoId('garcom')
    const hoje = new Date()
    hoje.setHours(0, 0, 0, 0)
    await comUnicidade(
      () =>
        c.insertOne({
          _id: id,
          codigo_garcom: d.codigo,
          cpf: d.cpf,
          nome: d.nome,
          data_admissao: hoje,
          percentual_comissao: d.comissao,
          status: 'ativo',
        }),
      MSG,
    )
    return (await this.buscarPorId(String(id)))!
  }

  // fn_atualizar_garcom: não afasta garçom com pedido aberto
  async atualizar(id: string, d: AtualizacaoGarcom): Promise<Garcom | null> {
    const n = num(id)
    if (d.status !== 'ativo' && (await existe('pedido', { id_garcom: n, status_pedido: 'aberto' }))) {
      throw new ErroDeNegocio('O garçom possui pedido aberto. Feche ou cancele o pedido antes de afastá-lo.', 409)
    }
    const c = await colecao('garcom')
    await c.updateOne(
      { _id: n },
      { $set: { nome: d.nome, percentual_comissao: d.comissao, status: d.status } },
    )
    return this.buscarPorId(id)
  }

  async temPedidoAberto(id: string): Promise<boolean> {
    return existe('pedido', { id_garcom: num(id), status_pedido: 'aberto' })
  }
}
