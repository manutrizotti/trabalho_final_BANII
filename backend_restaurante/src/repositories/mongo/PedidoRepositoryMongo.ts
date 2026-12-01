import {
  arredondar,
  colecao,
  comUnicidade,
  existe,
  formatarDataHora,
  lerDataHora,
  num,
  proximoId,
} from '../../db/mongo.js'
import { ErroDeNegocio } from '../../errors/ErroDeNegocio.js'
import {
  Pedido,
  type FormaPagamento,
  type ItemPedido,
  type Pagamento,
  type StatusEntrega,
} from '../../models/Pedido.js'
import type {
  FiltroPedidos,
  NovoItemPedido,
  NovoPedido,
  PedidoRepository,
} from '../PedidoRepository.js'

// Documento de pedido (itens e pagamentos ficam EMBUTIDOS; substituem item_pedido e conta):
// {
//   _id, tipo (1 salão | 2 delivery), status_pedido, pagou_dez_porcento, valor_total,
//   id_cliente, id_reserva, id_mesa, id_garcom, endereco_entrega, taxa_entrega, status_entrega,
//   data_hora_abertura: Date,
//   itens:      [{ id_item_pedido, id_cardapio, quantidade, valor_unitario, observacoes, status_cozinha }],
//   pagamentos: [{ id_conta, forma, valor_atribuido, data_hora }]
// }

const FORMAS = ['dinheiro', 'cartão de crédito', 'cartão de débito', 'PIX']
const JANELA_MS = 150 * 60 * 1000

const idOuNulo = (v: unknown) => (v === null || v === undefined ? null : String(v))

// cliente, mesa e garçom vêm de $lookup (o equivalente aos LEFT JOIN do SQL)
const JUNCOES: any[] = [
  { $lookup: { from: 'cliente', localField: 'id_cliente', foreignField: '_id', as: 'c' } },
  { $lookup: { from: 'mesa', localField: 'id_mesa', foreignField: '_id', as: 'm' } },
  { $lookup: { from: 'garcom', localField: 'id_garcom', foreignField: '_id', as: 'g' } },
  {
    $addFields: {
      nome_cliente: { $arrayElemAt: ['$c.nome_cliente', 0] },
      numero_mesa: { $arrayElemAt: ['$m.numero_mesa', 0] },
      nome_garcom: { $arrayElemAt: ['$g.nome', 0] },
    },
  },
  { $project: { c: 0, m: 0, g: 0 } },
]

function paraModelo(l: any): Pedido {
  return new Pedido(
    String(l._id),
    l.tipo === 1 ? 'salao' : 'delivery',
    l.status_pedido,
    l.pagou_dez_porcento,
    Number(l.valor_total),
    idOuNulo(l.id_cliente),
    l.nome_cliente ?? null,
    idOuNulo(l.id_reserva),
    l.endereco_entrega ?? null,
    l.taxa_entrega == null ? null : Number(l.taxa_entrega),
    l.status_entrega ?? null,
    formatarDataHora(l.data_hora_abertura),
    idOuNulo(l.id_mesa),
    l.numero_mesa ?? null,
    idOuNulo(l.id_garcom),
    l.nome_garcom ?? null,
  )
}

function paraItem(i: any, nome: string): ItemPedido {
  return {
    id: String(i.id_item_pedido),
    idCardapio: String(i.id_cardapio),
    nomeProduto: nome,
    quantidade: i.quantidade,
    valorUnitario: Number(i.valor_unitario),
    observacoes: i.observacoes ?? '',
    statusCozinha: i.status_cozinha,
  }
}

// fn_recalcular_total: itens + taxa de entrega, só enquanto o pedido está aberto.
// Update com pipeline (MongoDB 4.2+): calcula no próprio servidor, em uma operação atômica.
async function recalcularTotal(idPedido: number): Promise<void> {
  const pedidos = await colecao('pedido')
  await pedidos.updateOne({ _id: idPedido, status_pedido: 'aberto' }, [
    {
      $set: {
        valor_total: {
          $round: [
            {
              $add: [
                {
                  $sum: {
                    $map: {
                      input: '$itens',
                      as: 'i',
                      in: { $multiply: ['$$i.quantidade', '$$i.valor_unitario'] },
                    },
                  },
                },
                { $ifNull: ['$taxa_entrega', 0] },
              ],
            },
            2,
          ],
        },
      },
    },
  ])
}

// fn_finalizar_reserva_se_ultimo: quando o último pedido aberto da reserva encerra, ela é finalizada
async function finalizarReservaSeUltimo(idPedido: number): Promise<void> {
  const pedidos = await colecao('pedido')
  const p = await pedidos.findOne({ _id: idPedido }, { projection: { id_reserva: 1 } })
  if (p?.id_reserva == null) return
  if (await existe('pedido', { id_reserva: p.id_reserva, status_pedido: 'aberto' })) return
  const reservas = await colecao('reserva')
  await reservas.updateOne({ _id: p.id_reserva, status: 'em andamento' }, { $set: { status: 'finalizada' } })
}

export class PedidoRepositoryMongo implements PedidoRepository {
  // de inclusivo, ate exclusivo; sem valor = sem limite
  async listar(filtro: FiltroPedidos): Promise<Pedido[]> {
    const pedidos = await colecao('pedido')
    const match: any = {}
    if (filtro.tipo) match.tipo = filtro.tipo === 'salao' ? 1 : 2
    if (filtro.status) match.status_pedido = filtro.status
    const periodo: any = {}
    if (filtro.de) periodo.$gte = lerDataHora(filtro.de)
    if (filtro.ate) periodo.$lt = lerDataHora(filtro.ate)
    if (Object.keys(periodo).length) match.data_hora_abertura = periodo

    const docs = await pedidos
      .aggregate([
        { $match: match },
        { $sort: { _id: -1 } },
        ...JUNCOES,
        { $project: { itens: 0, pagamentos: 0 } },
      ])
      .toArray()
    return docs.map(paraModelo)
  }

  async buscarPorId(id: string): Promise<Pedido | null> {
    const pedidos = await colecao('pedido')
    const [doc] = await pedidos
      .aggregate([
        { $match: { _id: num(id) } },
        ...JUNCOES,
        // traz de uma vez os pratos usados nos itens, para pegar o nome
        { $lookup: { from: 'itens_cardapio', localField: 'itens.id_cardapio', foreignField: '_id', as: 'cardapio' } },
      ])
      .toArray()
    if (!doc) return null

    const nomes = new Map<number, string>(doc.cardapio.map((c: any) => [c._id, c.nome]))
    const pedido = paraModelo(doc)
    pedido.itens = [...(doc.itens ?? [])]
      .sort((a: any, b: any) => a.id_item_pedido - b.id_item_pedido)
      .map((i: any) => paraItem(i, nomes.get(i.id_cardapio) ?? ''))
    pedido.pagamentos = (doc.pagamentos ?? []).map(
      (p: any): Pagamento => ({
        forma: p.forma,
        valor: Number(p.valor_atribuido),
        dataHora: formatarDataHora(p.data_hora),
      }),
    )
    return pedido
  }

  async inserir(d: NovoPedido): Promise<Pedido> {
    const id =
      d.tipo === 'salao'
        ? await this.abrirSalao(Number(d.idMesa), Number(d.idGarcom), num(d.idCliente), num(d.idReserva))
        : await this.abrirDelivery(Number(d.idCliente), d.endereco, Number(d.taxaEntrega))
    return (await this.buscarPorId(String(id)))!
  }

  // fn_abrir_pedido_salao
  private async abrirSalao(
    idMesa: number, idGarcom: number, idCliente: number | null, idReserva: number | null,
  ): Promise<number> {
    const mesas = await colecao('mesa')
    const pedidos = await colecao('pedido')

    const mesa = await mesas.findOne({ _id: idMesa })
    if (mesa?.status_mesa !== 'ativa') throw new ErroDeNegocio(`A mesa ${idMesa} não existe ou não está ativa.`, 409)
    const msgAberto = `A mesa ${idMesa} já possui um pedido aberto.`
    if (await existe('pedido', { id_mesa: idMesa, status_pedido: 'aberto' })) throw new ErroDeNegocio(msgAberto, 409)

    const garcons = await colecao('garcom')
    const garcom = await garcons.findOne({ _id: idGarcom })
    if (garcom?.status !== 'ativo') throw new ErroDeNegocio(`O garçom ${idGarcom} não está ativo.`, 409)

    const agora = new Date()
    const reservas = await colecao('reserva')

    if (idReserva !== null) {
      const reserva = await reservas.findOne({ _id: idReserva })
      if (!reserva) throw new ErroDeNegocio('Reserva não encontrada.', 409)
      if (!reserva.id_mesas.includes(idMesa)) throw new ErroDeNegocio('A mesa não pertence a essa reserva.', 409)
      if (!['confirmada', 'em andamento'].includes(reserva.status)) {
        throw new ErroDeNegocio('A reserva não está confirmada nem em andamento.', 409)
      }
      if (Math.abs(reserva.data_hora.getTime() - agora.getTime()) >= JANELA_MS) {
        throw new ErroDeNegocio('A reserva só pode ser vinculada perto do horário.', 409)
      }
      idCliente = reserva.id_cliente
    } else if (
      await existe('reserva', {
        id_mesas: idMesa,
        status: { $in: ['pendente', 'confirmada'] },
        data_hora: { $gte: new Date(agora.getTime() - JANELA_MS), $lte: new Date(agora.getTime() + JANELA_MS) },
      })
    ) {
      throw new ErroDeNegocio('Mesa reservada para este horário. Cancele a reserva ou use outra mesa.', 409)
    }

    if (idCliente !== null && !(await existe('cliente', { _id: idCliente }))) {
      throw new ErroDeNegocio('Cliente não encontrado.', 409)
    }

    const id = await proximoId('pedido')
    // o índice único parcial (id_mesa + status aberto) barra duas aberturas simultâneas na mesma mesa
    await comUnicidade(
      () =>
        pedidos.insertOne({
          _id: id,
          tipo: 1,
          status_pedido: 'aberto',
          pagou_dez_porcento: false,
          valor_total: 0,
          id_cliente: idCliente,
          id_reserva: idReserva,
          endereco_entrega: null,
          taxa_entrega: null,
          status_entrega: null,
          data_hora_abertura: agora,
          id_mesa: idMesa,
          id_garcom: idGarcom,
          itens: [],
          pagamentos: [],
        }),
      { id_mesa: msgAberto },
    )

    if (idReserva !== null) {
      await reservas.updateOne({ _id: idReserva, status: 'confirmada' }, { $set: { status: 'em andamento' } })
    }
    return id
  }

  // fn_abrir_pedido_delivery
  private async abrirDelivery(idCliente: number, endereco: string, taxa: number): Promise<number> {
    if (!(await existe('cliente', { _id: idCliente }))) throw new ErroDeNegocio('Cliente não encontrado.', 409)
    const pedidos = await colecao('pedido')
    const id = await proximoId('pedido')
    await pedidos.insertOne({
      _id: id,
      tipo: 2,
      status_pedido: 'aberto',
      pagou_dez_porcento: false,
      valor_total: taxa,
      id_cliente: idCliente,
      id_reserva: null,
      endereco_entrega: endereco,
      taxa_entrega: taxa,
      status_entrega: 'preparando',
      data_hora_abertura: new Date(),
      id_mesa: null,
      id_garcom: null,
      itens: [],
      pagamentos: [],
    })
    return id
  }

  // fn_inserir_item_pedido: o preço é copiado do cardápio (valorUnitario não é necessário)
  async inserirItem(idPedido: string, d: NovoItemPedido): Promise<void> {
    const id = Number(idPedido)
    const pedidos = await colecao('pedido')

    const p = await pedidos.findOne({ _id: id }, { projection: { status_pedido: 1 } })
    if (p?.status_pedido !== 'aberto') throw new ErroDeNegocio('Este pedido não está aberto.', 409)

    const qtd = Number(d.quantidade)
    if (!(qtd >= 1 && qtd <= 99)) throw new ErroDeNegocio('A quantidade deve estar entre 1 e 99.', 409)

    const cardapio = await colecao('itens_cardapio')
    const prato = await cardapio.findOne({ _id: Number(d.idCardapio) })
    if (!prato) throw new ErroDeNegocio('Item do cardápio não encontrado.', 409)
    if (!prato.disponibilidade) throw new ErroDeNegocio('Este item está indisponível no momento.', 409)

    const idItem = await proximoId('item_pedido')
    const r = await pedidos.updateOne(
      { _id: id, status_pedido: 'aberto' },
      {
        $push: {
          itens: {
            id_item_pedido: idItem,
            id_cardapio: prato._id,
            quantidade: qtd,
            valor_unitario: Number(prato.preco),
            observacoes: d.observacoes || null,
            status_cozinha: 'aguardando preparo',
          },
        },
      },
    )
    if (!r.matchedCount) throw new ErroDeNegocio('Este pedido não está aberto.', 409)
    await recalcularTotal(id)
  }

  async buscarItem(idPedido: string, idItem: string): Promise<ItemPedido | null> {
    const pedidos = await colecao('pedido')
    const doc = await pedidos.findOne(
      { _id: Number(idPedido), 'itens.id_item_pedido': Number(idItem) },
      { projection: { itens: { $elemMatch: { id_item_pedido: Number(idItem) } } } },
    )
    const item = doc?.itens?.[0]
    if (!item) return null
    const cardapio = await colecao('itens_cardapio')
    const prato = await cardapio.findOne({ _id: item.id_cardapio }, { projection: { nome: 1 } })
    return paraItem(item, prato?.nome ?? '')
  }

  // fn_remover_item_pedido: só remove item que a cozinha ainda não começou
  async removerItem(idItem: string): Promise<void> {
    const n = Number(idItem)
    const pedidos = await colecao('pedido')
    const p = await pedidos.findOne(
      { 'itens.id_item_pedido': n },
      { projection: { status_pedido: 1, itens: { $elemMatch: { id_item_pedido: n } } } },
    )
    if (!p) throw new ErroDeNegocio('Item do pedido não encontrado.', 409)
    if (p.status_pedido !== 'aberto') throw new ErroDeNegocio('Este pedido não está aberto.', 409)
    if (p.itens[0].status_cozinha !== 'aguardando preparo') {
      throw new ErroDeNegocio('A cozinha já começou esse item e ele não pode mais ser removido.', 409)
    }
    const r = await pedidos.updateOne(
      { _id: p._id, status_pedido: 'aberto' },
      { $pull: { itens: { id_item_pedido: n, status_cozinha: 'aguardando preparo' } } },
    )
    if (!r.modifiedCount) throw new ErroDeNegocio('A cozinha já começou esse item e ele não pode mais ser removido.', 409)
    await recalcularTotal(p._id)
  }

  // o total é recalculado no servidor (itens + taxa); o valor recebido não é usado
  async atualizarTotal(idPedido: string, _total: number): Promise<void> {
    await recalcularTotal(Number(idPedido))
  }

  // fn_fechar_pedido: confere se está aberto, calcula o total e aplica os 10% (só no salão)
  async fechar(idPedido: string, pagouDezPorcento: boolean, _total: number): Promise<boolean> {
    const id = Number(idPedido)
    const pedidos = await colecao('pedido')
    const p = await pedidos.findOne({ _id: id })
    if (!p) throw new ErroDeNegocio(`Pedido ${idPedido} não encontrado.`, 409)
    if (p.status_pedido !== 'aberto') throw new ErroDeNegocio('Este pedido não está aberto.', 409)
    if (!p.itens?.length) throw new ErroDeNegocio('O pedido não possui itens.', 409)

    let total = arredondar(
      p.itens.reduce((s: number, i: any) => s + i.quantidade * i.valor_unitario, 0) + (p.taxa_entrega ?? 0),
    )
    const dez = p.tipo === 1 && pagouDezPorcento // delivery nunca paga os 10%
    if (dez) total = arredondar(total * 1.1)

    const r = await pedidos.updateOne(
      { _id: id, status_pedido: 'aberto' },
      { $set: { status_pedido: 'fechado', pagou_dez_porcento: dez, valor_total: total } },
    )
    if (!r.matchedCount) throw new ErroDeNegocio('Este pedido não está aberto.', 409)
    await finalizarReservaSeUltimo(id)
    return true
  }

  // fn_cancelar_pedido: não cancela se a cozinha já começou algum item
  async cancelar(idPedido: string): Promise<boolean> {
    const id = Number(idPedido)
    const pedidos = await colecao('pedido')
    const comecou = { itens: { $elemMatch: { status_cozinha: { $ne: 'aguardando preparo' } } } }

    const r = await pedidos.updateOne(
      { _id: id, status_pedido: 'aberto', itens: { $not: comecou.itens } },
      { $set: { status_pedido: 'cancelado' } },
    )
    if (!r.matchedCount) {
      if (await existe('pedido', { _id: id, ...comecou })) {
        throw new ErroDeNegocio('A cozinha já começou itens deste pedido, então ele não pode ser cancelado.', 409)
      }
      throw new ErroDeNegocio(`Pedido ${idPedido} não existe ou não está aberto.`, 409)
    }
    await finalizarReservaSeUltimo(id)
    return true
  }

  // fn_avancar_entrega: preparando -> saiu para entrega -> entregue (sempre o próximo passo)
  async alterarStatusEntrega(idPedido: string, _de: StatusEntrega, _para: StatusEntrega): Promise<boolean> {
    const id = Number(idPedido)
    const pedidos = await colecao('pedido')
    const passos: [string, string][] = [
      ['preparando', 'saiu para entrega'],
      ['saiu para entrega', 'entregue'],
    ]
    for (const [de, para] of passos) {
      const r = await pedidos.updateOne(
        { _id: id, tipo: 2, status_pedido: { $ne: 'cancelado' }, status_entrega: de },
        { $set: { status_entrega: para } },
      )
      if (r.modifiedCount) return true
    }
    throw new ErroDeNegocio(`Pedido ${idPedido} não é um delivery em andamento.`, 409)
  }

  // fn_registrar_pagamento: só em pedido fechado, sem exceder o restante da conta
  async inserirPagamento(idPedido: string, forma: FormaPagamento, valor: number): Promise<void> {
    const id = Number(idPedido)
    const v = Number(valor)
    const pedidos = await colecao('pedido')

    const p = await pedidos.findOne({ _id: id })
    if (!p) throw new ErroDeNegocio(`Pedido ${idPedido} não encontrado.`, 409)
    if (p.status_pedido !== 'fechado') {
      throw new ErroDeNegocio('A conta só recebe pagamentos depois que o pedido é fechado.', 409)
    }
    if (!(v > 0)) throw new ErroDeNegocio('Informe um valor de pagamento válido.', 409)
    if (!FORMAS.includes(forma as string)) throw new ErroDeNegocio('Forma de pagamento inválida.', 409)

    const pago = arredondar((p.pagamentos ?? []).reduce((s: number, x: any) => s + x.valor_atribuido, 0))
    if (pago >= p.valor_total) throw new ErroDeNegocio('Esse pedido já está quitado.', 409)
    if (arredondar(pago + v) > p.valor_total) {
      throw new ErroDeNegocio(`O valor excede o restante da conta (${arredondar(p.valor_total - pago).toFixed(2)}).`, 409)
    }

    const idConta = await proximoId('conta')
    // a condição $expr repete a checagem dentro do update, para não estourar o total com pagamentos simultâneos
    const r = await pedidos.updateOne(
      {
        _id: id,
        status_pedido: 'fechado',
        $expr: {
          $lte: [{ $round: [{ $add: [{ $sum: '$pagamentos.valor_atribuido' }, v] }, 2] }, '$valor_total'],
        },
      },
      { $push: { pagamentos: { id_conta: idConta, forma, valor_atribuido: v, data_hora: new Date() } } },
    )
    if (!r.matchedCount) throw new ErroDeNegocio('O valor excede o restante da conta.', 409)
  }

  async reservaTemPedidoAberto(idReserva: string): Promise<boolean> {
    return existe('pedido', { id_reserva: Number(idReserva), status_pedido: 'aberto' })
  }
}
