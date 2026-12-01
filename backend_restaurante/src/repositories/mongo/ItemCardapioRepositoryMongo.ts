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
import { ItemCardapio, ItemComposicao } from '../../models/ItemCardapio.js'
import type {
  AtualizacaoItem,
  FiltroItens,
  ItemCardapioRepository,
  NovoItem,
} from '../ItemCardapioRepository.js'

// No Mongo a composição do combo fica EMBUTIDA no próprio documento do combo:
//   { _id, nome, eh_combo: true, composicao: [{ id_item, quantidade }, ...] }
// (substitui a tabela `composicao`; o nome do item é buscado com $lookup)

function paraModelo(linha: any): ItemCardapio {
  return new ItemCardapio(
    String(linha._id),
    linha.codigo_cardapio,
    linha.categoria ?? null,
    linha.nome,
    linha.descricao ?? '',
    Number(linha.preco),
    linha.tempo_preparo_minutos ?? 0,
    linha.disponibilidade,
    linha.eh_combo,
    linha.imagem ?? null,
  )
}

const validarQuantidade = (q: number) => {
  if (!(q >= 1 && q <= 99)) throw new ErroDeNegocio('Quantidade deve estar entre 1 e 99.', 409)
}

export class ItemCardapioRepositoryMongo implements ItemCardapioRepository {
  async listar(filtro: FiltroItens): Promise<ItemCardapio[]> {
    const c = await colecao('itens_cardapio')
    const f: any = {}
    if (filtro.categoria === 'combos') f.eh_combo = true
    else if (filtro.categoria) f.categoria = filtro.categoria
    if (filtro.disponivel !== undefined && filtro.disponivel !== null) f.disponibilidade = filtro.disponivel
    if (filtro.nome) f.nome = regex(filtro.nome)
    const docs = await c.find(f).sort({ nome: 1 }).collation(COLLATION).toArray()
    return docs.map(paraModelo)
  }

  async buscarPorId(id: string): Promise<ItemCardapio | null> {
    const c = await colecao('itens_cardapio')
    const doc = await c.findOne({ _id: num(id) })
    return doc ? paraModelo(doc) : null
  }

  async buscarPorCodigo(codigo: string): Promise<ItemCardapio | null> {
    const c = await colecao('itens_cardapio')
    const doc = await c.findOne({ codigo_cardapio: codigo })
    return doc ? paraModelo(doc) : null
  }

  async inserir(d: NovoItem): Promise<ItemCardapio> {
    const c = await colecao('itens_cardapio')
    const id = await proximoId('itens_cardapio')
    const ehCombo = d.ehCombo ?? false
    await comUnicidade(
      () =>
        c.insertOne({
          _id: id,
          codigo_cardapio: d.codigo,
          categoria: d.categoria ?? null,
          nome: d.nome,
          descricao: d.descricao ?? null,
          preco: Number(d.preco),
          tempo_preparo_minutos: d.tempoPreparoMinutos,
          disponibilidade: true,
          eh_combo: ehCombo,
          imagem: null,
          ...(ehCombo ? { composicao: [] } : {}),
        }),
      { codigo_cardapio: 'Já existe um item com esse código.' },
    )
    return (await this.buscarPorId(String(id)))!
  }

  async atualizar(id: string, d: AtualizacaoItem): Promise<ItemCardapio | null> {
    const c = await colecao('itens_cardapio')
    await c.updateOne(
      { _id: num(id) },
      {
        $set: {
          nome: d.nome,
          descricao: d.descricao,
          preco: Number(d.preco),
          tempo_preparo_minutos: d.tempoPreparoMinutos,
          disponibilidade: d.disponivel,
        },
      },
    )
    return this.buscarPorId(id)
  }

  // o histórico de vendas está dentro dos pedidos (array itens)
  async temHistoricoDeVendas(id: string): Promise<boolean> {
    return existe('pedido', { 'itens.id_cardapio': num(id) })
  }

  async inativar(id: string): Promise<void> {
    await this.excluirOuInativar(Number(id))
  }

  async excluir(id: string): Promise<void> {
    await this.excluirOuInativar(Number(id))
  }

  // fn_excluir_item: com histórico só inativa; sem histórico apaga
  private async excluirOuInativar(id: number): Promise<void> {
    const c = await colecao('itens_cardapio')
    if (await existe('pedido', { 'itens.id_cardapio': id })) {
      await c.updateOne({ _id: id }, { $set: { disponibilidade: false } })
      return
    }
    await c.deleteOne({ _id: id })
    // equivalente ao ON DELETE CASCADE de composicao.id_item
    await c.updateMany({ 'composicao.id_item': id }, { $pull: { composicao: { id_item: id } } })
  }

  async listarComposicao(idCombo: string): Promise<ItemComposicao[]> {
    const c = await colecao('itens_cardapio')
    const linhas = await c
      .aggregate(
        [
          { $match: { _id: num(idCombo) } },
          { $unwind: '$composicao' },
          { $lookup: { from: 'itens_cardapio', localField: 'composicao.id_item', foreignField: '_id', as: 'item' } },
          { $unwind: '$item' },
          { $project: { _id: 0, id_item: '$composicao.id_item', nome: '$item.nome', quantidade: '$composicao.quantidade' } },
          { $sort: { nome: 1 } },
        ],
        { collation: COLLATION },
      )
      .toArray()
    return linhas.map((r) => new ItemComposicao(String(r.id_item), r.nome, r.quantidade))
  }

  // fn_adicionar_composicao
  async adicionarNaComposicao(idCombo: string, idItem: string, quantidade: number): Promise<void> {
    const c = await colecao('itens_cardapio')
    const nCombo = Number(idCombo)
    const nItem = Number(idItem)

    const combo = await c.findOne({ _id: nCombo }, { projection: { eh_combo: 1 } })
    if (!combo?.eh_combo) throw new ErroDeNegocio(`O item ${idCombo} não é um combo.`, 409)
    const item = await c.findOne({ _id: nItem }, { projection: { eh_combo: 1 } })
    if (!item || item.eh_combo) {
      throw new ErroDeNegocio(`O item ${idItem} não existe ou é um combo (combo não contém combo).`, 409)
    }
    validarQuantidade(quantidade)

    // o filtro $ne faz o papel da PRIMARY KEY (id_combo, id_item)
    const r = await c.updateOne(
      { _id: nCombo, 'composicao.id_item': { $ne: nItem } },
      { $push: { composicao: { id_item: nItem, quantidade: Number(quantidade) } } },
    )
    if (!r.matchedCount) throw new ErroDeNegocio('Esse item já faz parte do combo.', 409)
  }

  async atualizarQuantidadeNaComposicao(idCombo: string, idItem: string, quantidade: number): Promise<void> {
    validarQuantidade(quantidade)
    const c = await colecao('itens_cardapio')
    const r = await c.updateOne(
      { _id: Number(idCombo), 'composicao.id_item': Number(idItem) },
      { $set: { 'composicao.$.quantidade': Number(quantidade) } },
    )
    if (!r.matchedCount) throw new ErroDeNegocio('Item não faz parte do combo.', 409)
  }

  async removerDaComposicao(idCombo: string, idItem: string): Promise<void> {
    const c = await colecao('itens_cardapio')
    await c.updateOne({ _id: Number(idCombo) }, { $pull: { composicao: { id_item: Number(idItem) } } })
  }

  async atualizarImagem(id: string, imagem: string | null): Promise<void> {
    const c = await colecao('itens_cardapio')
    await c.updateOne({ _id: Number(id) }, { $set: { imagem } })
  }
}
