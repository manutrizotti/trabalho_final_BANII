import {
  colecao,
  comUnicidade,
  escapar,
  existe,
  num,
  proximoId,
} from '../../db/mongo.js'
import { ErroDeNegocio } from '../../errors/ErroDeNegocio.js'
import { Mesa } from '../../models/Mesa.js'
import type { StatusMesa } from '../../models/Mesa.js'
import type {
  AtualizacaoMesa,
  FiltroMesas,
  MesaRepository,
  NovaMesa,
} from '../MesaRepository.js'

// "id_pedido_aberto" não é gravado na mesa: é calculado com $lookup em pedido (como o subselect do SQL)
const BUSCAR_ABERTOS = {
  $lookup: {
    from: 'pedido',
    let: { idMesa: '$_id' },
    pipeline: [
      { $match: { $expr: { $and: [{ $eq: ['$id_mesa', '$$idMesa'] }, { $eq: ['$status_pedido', 'aberto'] }] } } },
      { $project: { _id: 1 } },
      { $limit: 1 },
    ],
    as: 'abertos',
  },
}

async function consultar(match: object, apenasLivres = false): Promise<Mesa[]> {
  const c = await colecao('mesa')
  const pipeline: any[] = [{ $match: match }, BUSCAR_ABERTOS]
  if (apenasLivres) pipeline.push({ $match: { abertos: { $size: 0 } } })
  pipeline.push(
    { $addFields: { id_pedido_aberto: { $arrayElemAt: ['$abertos._id', 0] } } },
    { $project: { abertos: 0 } },
    { $sort: { numero_mesa: 1 } },
  )
  const docs = await c.aggregate(pipeline).toArray()
  return docs.map(paraModelo)
}

function paraModelo(l: any): Mesa {
  return new Mesa(
    String(l._id),
    l.numero_mesa,
    l.localizacao,
    l.capacidade_pessoas,
    l.status_mesa,
    l.id_pedido_aberto ? String(l.id_pedido_aberto) : null,
  )
}

export class MesaRepositoryMongo implements MesaRepository {
  // nunca lista removidas; "livre" = ativa e sem pedido aberto
  async listar(filtro: FiltroMesas): Promise<Mesa[]> {
    const match: any = { status_mesa: { $ne: 'removida' } }
    if (filtro.localizacao) match.localizacao = filtro.localizacao
    if (filtro.busca) {
      match.$expr = { $regexMatch: { input: { $toString: '$numero_mesa' }, regex: escapar(filtro.busca) } }
    }
    if (filtro.apenasLivres) match.status_mesa = 'ativa'
    return consultar(match, filtro.apenasLivres ?? false)
  }

  async buscarPorId(id: string): Promise<Mesa | null> {
    return (await consultar({ _id: num(id) }))[0] ?? null
  }

  async buscarPorNumero(numero: number): Promise<Mesa | null> {
    return (await consultar({ numero_mesa: numero }))[0] ?? null
  }

  // fn_inserir_mesa: se o número pertence a uma mesa removida, ela é reativada
  async inserir(d: NovaMesa): Promise<Mesa> {
    const c = await colecao('mesa')
    const msg = `Já existe uma mesa com o número ${d.numero}.`
    const existente = await c.findOne({ numero_mesa: d.numero })

    if (!existente) {
      const id = await proximoId('mesa')
      await comUnicidade(
        () =>
          c.insertOne({
            _id: id,
            numero_mesa: d.numero,
            localizacao: d.localizacao,
            capacidade_pessoas: d.capacidade,
            status_mesa: 'ativa',
          }),
        { numero_mesa: msg },
      )
      return (await this.buscarPorId(String(id)))!
    }
    if (existente.status_mesa !== 'removida') throw new ErroDeNegocio(msg, 409)

    await c.updateOne(
      { _id: existente._id },
      { $set: { localizacao: d.localizacao, capacidade_pessoas: d.capacidade, status_mesa: 'ativa' } },
    )
    return (await this.buscarPorId(String(existente._id)))!
  }

  async atualizar(id: string, d: AtualizacaoMesa): Promise<Mesa | null> {
    await this.gravar(Number(id), d.localizacao, d.capacidade, d.status)
    return this.buscarPorId(id)
  }

  async alterarStatus(id: string, status: StatusMesa): Promise<void> {
    if (status === 'removida') {
      await this.remover(Number(id))
      return
    }
    const mesa = await this.buscarPorId(id)
    if (mesa) await this.gravar(Number(id), mesa.localizacao, mesa.capacidade, status)
  }

  async temHistorico(id: string): Promise<boolean> {
    return this.mesaTemHistorico(Number(id))
  }

  async excluir(id: string): Promise<void> {
    await this.remover(Number(id))
  }

  // ---- regras que estavam nas funções SQL ----

  // fn_atualizar_mesa
  private async gravar(id: number, localizacao: string, capacidade: number, status: string): Promise<void> {
    if (status === 'quebrada' && (await existe('pedido', { id_mesa: id, status_pedido: 'aberto' }))) {
      throw new ErroDeNegocio('Feche o pedido aberto antes de marcar a mesa como quebrada.', 409)
    }
    const c = await colecao('mesa')
    await c.updateOne(
      { _id: id },
      { $set: { localizacao, capacidade_pessoas: capacidade, status_mesa: status } },
    )
  }

  private async mesaTemHistorico(id: number): Promise<boolean> {
    return (await existe('pedido', { id_mesa: id })) || (await existe('reserva', { id_mesas: id }))
  }

  // fn_remover_mesa: com histórico só marca como removida; sem histórico apaga
  private async remover(id: number): Promise<void> {
    if (await existe('pedido', { id_mesa: id, status_pedido: 'aberto' })) {
      throw new ErroDeNegocio('A mesa possui um pedido aberto e não pode ser removida.', 409)
    }
    const c = await colecao('mesa')
    if (await this.mesaTemHistorico(id)) {
      await c.updateOne({ _id: id }, { $set: { status_mesa: 'removida' } })
    } else {
      await c.deleteOne({ _id: id })
    }
  }
}
