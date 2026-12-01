import {
  colecao,
} from '../../db/mongo.js'
import { ErroDeNegocio } from '../../errors/ErroDeNegocio.js'
import { ItemCozinha, type StatusCozinha } from '../../models/ItemCozinha.js'
import type { CozinhaRepository } from '../CozinhaRepository.js'

// Os itens da cozinha vivem dentro de pedido.itens. Para listar, "abrimos" o array com $unwind
// e juntamos nome do prato e número da mesa com $lookup.
function pipelineItens(filtroPedido: object, filtroItem: object): any[] {
  return [
    { $match: filtroPedido },
    { $unwind: '$itens' },
    { $match: filtroItem },
    { $lookup: { from: 'itens_cardapio', localField: 'itens.id_cardapio', foreignField: '_id', as: 'cardapio' } },
    { $unwind: '$cardapio' },
    { $lookup: { from: 'mesa', localField: 'id_mesa', foreignField: '_id', as: 'mesa' } },
    { $unwind: { path: '$mesa', preserveNullAndEmptyArrays: true } }, // delivery não tem mesa
    {
      $project: {
        _id: 0,
        id_item_pedido: '$itens.id_item_pedido',
        nome: '$cardapio.nome',
        numero_mesa: '$mesa.numero_mesa',
        quantidade: '$itens.quantidade',
        status_cozinha: '$itens.status_cozinha',
      },
    },
    { $sort: { id_item_pedido: 1 } },
  ]
}

function paraModelo(l: any): ItemCozinha {
  return new ItemCozinha(String(l.id_item_pedido), l.nome, l.numero_mesa ?? null, l.quantidade, l.status_cozinha)
}

const PROXIMO: Record<string, string> = {
  'aguardando preparo': 'em preparo',
  'em preparo': 'pronto',
  pronto: 'servido',
}

export class CozinhaRepositoryMongo implements CozinhaRepository {
  // itens não servidos de pedidos não cancelados, na ordem em que foram adicionados
  async listarPendentes(): Promise<ItemCozinha[]> {
    const pedidos = await colecao('pedido')
    const linhas = await pedidos
      .aggregate(
        pipelineItens(
          {
            status_pedido: { $ne: 'cancelado' },
            itens: { $elemMatch: { status_cozinha: { $ne: 'servido' } } },
          },
          { 'itens.status_cozinha': { $ne: 'servido' } },
        ),
      )
      .toArray()
    return linhas.map(paraModelo)
  }

  async buscarPorId(id: string): Promise<ItemCozinha | null> {
    const n = Number(id)
    const pedidos = await colecao('pedido')
    const [linha] = await pedidos
      .aggregate(pipelineItens({ 'itens.id_item_pedido': n }, { 'itens.id_item_pedido': n }))
      .toArray()
    return linha ? paraModelo(linha) : null
  }

  // fn_avancar_item: aguardando preparo -> em preparo -> pronto -> servido (única transição possível)
  async alterarStatus(id: string, _de: StatusCozinha, _para: StatusCozinha): Promise<boolean> {
    const n = Number(id)
    const pedidos = await colecao('pedido')
    const doc = await pedidos.findOne(
      { 'itens.id_item_pedido': n },
      { projection: { itens: { $elemMatch: { id_item_pedido: n } } } },
    )
    const atual: string | undefined = doc?.itens?.[0]?.status_cozinha
    const novo = atual ? PROXIMO[atual] : undefined
    if (!novo) throw new ErroDeNegocio(`Item ${id} não encontrado ou já servido.`, 409)

    // só atualiza se o status ainda for o que lemos (evita avançar duas vezes em chamadas simultâneas)
    const r = await pedidos.updateOne(
      { itens: { $elemMatch: { id_item_pedido: n, status_cozinha: atual } } },
      { $set: { 'itens.$.status_cozinha': novo } },
    )
    if (!r.matchedCount) throw new ErroDeNegocio(`Item ${id} não encontrado ou já servido.`, 409)
    return true
  }
}
