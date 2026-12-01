import {
  colecao,
  existe,
  formatarDataHora,
  lerDataHora,
  num,
  proximoId,
} from '../../db/mongo.js'
import { ErroDeNegocio } from '../../errors/ErroDeNegocio.js'
import { Reserva } from '../../models/Reserva.js'
import type {
  AtualizacaoReserva,
  FiltroReservas,
  NovaReserva,
  ReservaRepository,
} from '../ReservaRepository.js'

// Documento: { _id, id_cliente, data_hora: Date, numero_pessoas, status, observacoes, id_mesas: [1, 2] }
// (substitui a tabela reserva_mesa por um array de ids de mesa)

const DURACAO_MS = 150 * 60 * 1000 // uma reserva ocupa a mesa por 2h30

const JUNCOES: any[] = [
  { $lookup: { from: 'cliente', localField: 'id_cliente', foreignField: '_id', as: 'cliente' } },
  { $unwind: '$cliente' },
  { $lookup: { from: 'mesa', localField: 'id_mesas', foreignField: '_id', as: 'mesas' } },
]

function paraModelo(l: any): Reserva {
  return new Reserva(
    String(l._id),
    String(l.id_cliente),
    l.cliente.nome_cliente,
    formatarDataHora(l.data_hora),
    l.numero_pessoas,
    l.status,
    l.observacoes ?? '',
    [...l.mesas]
      .sort((a: any, b: any) => a.numero_mesa - b.numero_mesa)
      .map((m: any) => ({ id: String(m._id), numero: m.numero_mesa })),
  )
}

export class ReservaRepositoryMongo implements ReservaRepository {
  // de inclusivo, ate exclusivo; sem valor = sem limite
  async listar(filtro: FiltroReservas): Promise<Reserva[]> {
    const reservas = await colecao('reserva')
    const match: any = {}
    if (filtro.status) match.status = filtro.status
    const periodo: any = {}
    if (filtro.de) periodo.$gte = lerDataHora(filtro.de)
    if (filtro.ate) periodo.$lt = lerDataHora(filtro.ate)
    if (Object.keys(periodo).length) match.data_hora = periodo

    const docs = await reservas
      .aggregate([{ $match: match }, { $sort: { data_hora: 1 } }, ...JUNCOES])
      .toArray()
    return docs.map(paraModelo)
  }

  async buscarPorId(id: string): Promise<Reserva | null> {
    const reservas = await colecao('reserva')
    const [doc] = await reservas.aggregate([{ $match: { _id: num(id) } }, ...JUNCOES]).toArray()
    return doc ? paraModelo(doc) : null
  }

  // fn_inserir_reserva: valida data, mesas, capacidade e conflito de horário
  async inserir(d: NovaReserva): Promise<Reserva> {
    const dataHora = lerDataHora(d.dataHora)
    const idMesas = (d.idMesas ?? []).map(Number)

    if (dataHora.getTime() < Date.now()) {
      throw new ErroDeNegocio('Não é possível reservar para uma data e hora no passado.', 409)
    }
    if (idMesas.length === 0) throw new ErroDeNegocio('A reserva precisa de ao menos uma mesa.', 409)

    const idCliente = Number(d.idCliente)
    if (!(await existe('cliente', { _id: idCliente }))) throw new ErroDeNegocio('Cliente não encontrado.', 409)

    const mesas = await colecao('mesa')
    const ativas = await mesas.find({ _id: { $in: idMesas }, status_mesa: 'ativa' }).toArray()
    if (ativas.length !== idMesas.length) {
      throw new ErroDeNegocio('Alguma das mesas não existe, está repetida ou não está ativa.', 409)
    }
    const capacidade = ativas.reduce((s: number, m: any) => s + m.capacidade_pessoas, 0)
    if (capacidade < d.numeroPessoas) {
      throw new ErroDeNegocio(
        `Capacidade insuficiente: as mesas comportam ${capacidade} pessoas, mas a reserva é para ${d.numeroPessoas}.`,
        409,
      )
    }
    for (const idMesa of idMesas) {
      if (await this.conflito(idMesa, dataHora)) {
        throw new ErroDeNegocio(`A mesa ${idMesa} não está livre neste horário.`, 409)
      }
    }

    const reservas = await colecao('reserva')
    const id = await proximoId('reserva')
    await reservas.insertOne({
      _id: id,
      id_cliente: idCliente,
      data_hora: dataHora,
      numero_pessoas: d.numeroPessoas,
      status: 'confirmada',
      observacoes: d.observacoes || null,
      id_mesas: idMesas,
    })
    return (await this.buscarPorId(String(id)))!
  }

  // fn_atualizar_reserva: só status e observações mudam, e o status segue as transições permitidas
  async atualizar(id: string, d: AtualizacaoReserva): Promise<Reserva | null> {
    const reservas = await colecao('reserva')
    const n = Number(id)
    const atual = await reservas.findOne({ _id: n })
    if (!atual) throw new ErroDeNegocio(`Reserva ${id} não encontrada.`, 409)

    const PERMITIDAS: Record<string, string[]> = {
      pendente: ['confirmada', 'cancelada'],
      confirmada: ['em andamento', 'cancelada'],
      'em andamento': ['finalizada', 'cancelada'],
    }
    if (d.status !== atual.status && !PERMITIDAS[atual.status]?.includes(d.status)) {
      throw new ErroDeNegocio(`Transição inválida: de "${atual.status}" para "${d.status}".`, 409)
    }
    await reservas.updateOne({ _id: n }, { $set: { status: d.status, observacoes: d.observacoes || null } })
    return this.buscarPorId(id)
  }

  // a duração (2h30) está fixa, por isso o parâmetro não é usado aqui (igual à versão Postgres)
  async mesaTemConflito(idMesa: string, dataHora: string, _duracaoMinutos: number): Promise<boolean> {
    return this.conflito(Number(idMesa), lerDataHora(dataHora))
  }

  // fn_mesa_tem_conflito: outra reserva ativa a menos de 2h30 de distância
  private conflito(idMesa: number, dataHora: Date): Promise<boolean> {
    const t = dataHora.getTime()
    return existe('reserva', {
      id_mesas: idMesa,
      status: { $in: ['pendente', 'confirmada', 'em andamento'] },
      data_hora: { $gt: new Date(t - DURACAO_MS), $lt: new Date(t + DURACAO_MS) },
    })
  }
}
