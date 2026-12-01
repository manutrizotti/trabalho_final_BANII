import 'dotenv/config'
import { arredondar, colecao, conectarMongo, desconectarMongo, formatarDataHora, proximoId } from './db/mongo.js'
import { ClienteRepositoryMongo } from './repositories/mongo/ClienteRepositoryMongo.js'
import { CozinhaRepositoryMongo } from './repositories/mongo/CozinhaRepositoryMongo.js'
import { GarcomRepositoryMongo } from './repositories/mongo/GarcomRepositoryMongo.js'
import { ItemCardapioRepositoryMongo } from './repositories/mongo/ItemCardapioRepositoryMongo.js'
import { MesaRepositoryMongo } from './repositories/mongo/MesaRepositoryMongo.js'
import { PedidoRepositoryMongo } from './repositories/mongo/PedidoRepositoryMongo.js'
import { ReservaRepositoryMongo } from './repositories/mongo/ReservaRepositoryMongo.js'

// Dados fictícios (equivalente ao seed.sql). Apaga os dados atuais e recria tudo.
// Datas de reservas e pedidos são relativas a "agora".
//   npx tsx src/seed.ts      (ou o mesmo comando que você usa para rodar o server.ts)

const mesaRepo = new MesaRepositoryMongo()
const garcomRepo = new GarcomRepositoryMongo()
const clienteRepo = new ClienteRepositoryMongo()
const itemRepo = new ItemCardapioRepositoryMongo()
const reservaRepo = new ReservaRepositoryMongo()
const pedidoRepo = new PedidoRepositoryMongo()
const cozinhaRepo = new CozinhaRepositoryMongo()

const DIA = 24 * 60 * 60 * 1000
const HORA = 60 * 60 * 1000

async function idPor(nomeColecao: string, filtro: object): Promise<string> {
  const doc = await (await colecao(nomeColecao)).findOne(filtro)
  if (!doc) throw new Error(`Não encontrado em ${nomeColecao}: ${JSON.stringify(filtro)}`)
  return String(doc._id)
}
const mesaId = (numero: number) => idPor('mesa', { numero_mesa: numero })
const garcomId = (codigo: string) => idPor('garcom', { codigo_garcom: codigo })
const clienteId = (telefone: string) => idPor('cliente', { telefone })
const cardapioId = (codigo: string) => idPor('itens_cardapio', { codigo_cardapio: codigo })

const daqui = (ms: number) => formatarDataHora(new Date(Date.now() + ms))

async function adicionar(idPedido: string, codigo: string, quantidade: number, observacoes?: string) {
  await pedidoRepo.inserirItem(idPedido, {
    idCardapio: await cardapioId(codigo),
    quantidade,
    observacoes: observacoes ?? '',
  } as any)
}

async function servirTudo(idPedido: string) {
  const pedidos = await colecao('pedido')
  await pedidos.updateOne({ _id: Number(idPedido) }, { $set: { 'itens.$[].status_cozinha': 'servido' } })
}

async function totalDe(idPedido: string): Promise<number> {
  const pedidos = await colecao('pedido')
  return (await pedidos.findOne({ _id: Number(idPedido) }))!.valor_total
}

async function recuarAbertura(idPedido: string, ms: number) {
  const pedidos = await colecao('pedido')
  await pedidos.updateOne({ _id: Number(idPedido) }, { $set: { data_hora_abertura: new Date(Date.now() - ms) } })
}

async function abrirSalao(mesa: number, garcom: string, telefoneCliente?: string): Promise<string> {
  const p = await pedidoRepo.inserir({
    tipo: 'salao',
    idMesa: await mesaId(mesa),
    idGarcom: await garcomId(garcom),
    idCliente: telefoneCliente ? await clienteId(telefoneCliente) : null,
    idReserva: null,
  } as any)
  return p.id
}

async function abrirDelivery(telefoneCliente: string, endereco: string, taxa: number): Promise<string> {
  const p = await pedidoRepo.inserir({
    tipo: 'delivery',
    idCliente: await clienteId(telefoneCliente),
    endereco,
    taxaEntrega: taxa,
  } as any)
  return p.id
}

async function limpar() {
  for (const nome of ['cliente', 'mesa', 'garcom', 'itens_cardapio', 'reserva', 'pedido', 'contadores']) {
    await (await colecao(nome)).deleteMany({})
  }
}

async function main() {
  await conectarMongo()
  await limpar()

  // MESAS
  const mesas: [number, string, number][] = [
    [1, 'salão', 4], [2, 'salão', 4], [3, 'salão', 6], [4, 'salão', 2],
    [5, 'varanda', 4], [6, 'varanda', 4], [7, 'mezanino', 8], [8, 'mezanino', 2],
  ]
  for (const [numero, localizacao, capacidade] of mesas) {
    await mesaRepo.inserir({ numero, localizacao, capacidade } as any)
  }
  await (await colecao('mesa')).updateOne({ numero_mesa: 8 }, { $set: { status_mesa: 'quebrada' } })

  // GARÇONS
  const garcons: [string, string, string, number][] = [
    ['G001', '11122233344', 'Ana Souza', 5],
    ['G002', '22233344455', 'Bruno Lima', 7],
    ['G003', '33344455566', 'Carla Dias', 5],
    ['G004', '44455566677', 'Diego Rocha', 10],
    ['G005', '55566677788', 'Elisa Prado', 6],
  ]
  for (const [codigo, cpf, nome, comissao] of garcons) {
    await garcomRepo.inserir({ codigo, cpf, nome, comissao } as any)
  }
  const g = await colecao('garcom')
  const admissao = (iso: string) => new Date(`${iso}T00:00:00`)
  await g.updateOne({ codigo_garcom: 'G003' }, { $set: { status: 'de ferias', data_admissao: admissao('2024-05-20') } })
  await g.updateOne({ codigo_garcom: 'G004' }, { $set: { status: 'demitido', data_admissao: admissao('2022-11-15') } })
  await g.updateOne({ codigo_garcom: 'G001' }, { $set: { data_admissao: admissao('2024-02-10') } })
  await g.updateOne({ codigo_garcom: 'G002' }, { $set: { data_admissao: admissao('2023-08-01') } })
  await g.updateOne({ codigo_garcom: 'G005' }, { $set: { data_admissao: admissao('2025-01-12') } })

  // CLIENTES
  const clientes: [string, string][] = [
    ['Amanda Ribeiro', '47991110001'], ['Bernardo Alves', '47991110002'],
    ['Camila Fontes', '47991110003'], ['Daniel Moreira', '47991110004'],
    ['Eduarda Nunes', '47991110005'], ['Fábio Teixeira', '47991110006'],
    ['Gabriela Santos', '47991110007'], ['Henrique Costa', '47991110008'],
  ]
  for (const [nome, telefone] of clientes) await clienteRepo.inserir({ nome, telefone })

  // CARDÁPIO
  const itens: [string, string | null, string, string, number, number, boolean?][] = [
    ['ENT01', 'entradas', 'Bruschetta de Tomate', 'Pão italiano tostado com tomate fresco, manjericão e azeite.', 28, 10],
    ['ENT02', 'entradas', 'Carpaccio de Carne', 'Fatias finas de carne com rúcula, parmesão e alcaparras.', 42, 12],
    ['ENT03', 'entradas', 'Burrata com Tomates', 'Burrata cremosa servida com tomates confitados e pesto.', 48, 8],
    ['PRA01', 'pratos principais', 'Fettuccine Alfredo', 'Massa fresca ao molho cremoso de manteiga e parmesão.', 58, 20],
    ['PRA02', 'pratos principais', 'Spaghetti Carbonara', 'Spaghetti com pancetta, gema, pecorino e pimenta-do-reino.', 62, 20],
    ['PRA03', 'pratos principais', 'Risoto de Cogumelos', 'Arroz arbóreo com mix de cogumelos e finalização de parmesão.', 68, 30],
    ['PRA04', 'pratos principais', 'Lasanha à Bolonhesa', 'Camadas de massa, molho de carne e queijo gratinado.', 64, 25],
    ['PRA05', 'pratos principais', 'Filé ao Molho Madeira', 'Filé mignon grelhado com molho madeira e batatas rústicas.', 89, 30],
    ['SOB01', 'sobremesas', 'Tiramisù', 'Clássico italiano com café, mascarpone e cacau.', 30, 5],
    ['SOB02', 'sobremesas', 'Panna Cotta', 'Creme de baunilha com calda de frutas vermelhas.', 28, 5],
    ['SOB03', 'sobremesas', 'Gelato Artesanal', 'Duas bolas de gelato, sabores do dia.', 24, 3],
    ['BAL01', 'bebidas alcoólicas', 'Vinho Tinto (taça)', 'Taça de vinho tinto da casa.', 32, 2],
    ['BAL02', 'bebidas alcoólicas', 'Aperol Spritz', 'Aperol, espumante e água com gás, com fatia de laranja.', 34, 4],
    ['BAL03', 'bebidas alcoólicas', 'Chope Pilsen', 'Chope gelado de 300 ml.', 14, 2],
    ['BNA01', 'bebidas não alcoólicas', 'Água com Gás', 'Garrafa de 500 ml.', 8, 1],
    ['BNA02', 'bebidas não alcoólicas', 'Suco de Laranja', 'Suco natural de laranja, 400 ml.', 12, 3],
    ['BNA03', 'bebidas não alcoólicas', 'Limonata Italiana', 'Limão siciliano, hortelã e água com gás.', 14, 3],
    ['CMB01', null, 'Combo Casal', 'Entrada para dividir, dois pratos principais e uma sobremesa.', 190, 30, true],
    ['CMB02', null, 'Combo Massa e Vinho', 'Um prato de massa com uma taça de vinho tinto.', 82, 20, true],
  ]
  for (const [codigo, categoria, nome, descricao, preco, tempoPreparoMinutos, ehCombo] of itens) {
    await itemRepo.inserir({ codigo, categoria, nome, descricao, preco, tempoPreparoMinutos, ehCombo: ehCombo ?? false } as any)
  }
  await (await colecao('itens_cardapio')).updateOne({ codigo_cardapio: 'PRA05' }, { $set: { disponibilidade: false } })

  const composicao: [string, string, number][] = [
    ['CMB01', 'ENT01', 1], ['CMB01', 'PRA01', 2], ['CMB01', 'SOB01', 1],
    ['CMB02', 'PRA02', 1], ['CMB02', 'BAL01', 1],
  ]
  for (const [combo, item, qtd] of composicao) {
    await itemRepo.adicionarNaComposicao(await cardapioId(combo), await cardapioId(item), qtd)
  }

  // RESERVAS FUTURAS
  const amanha20h = new Date()
  amanha20h.setDate(amanha20h.getDate() + 1)
  amanha20h.setHours(20, 0, 0, 0)

  await reservaRepo.inserir({
    idCliente: await clienteId('47991110001'), dataHora: formatarDataHora(amanha20h), numeroPessoas: 4,
    observacoes: 'Aniversário, levar vela para o tiramisù.', idMesas: [await mesaId(1)],
  } as any)
  await reservaRepo.inserir({
    idCliente: await clienteId('47991110002'), dataHora: daqui(3 * DIA), numeroPessoas: 6,
    observacoes: 'Prefere mesa mais reservada.', idMesas: [await mesaId(3)],
  } as any)
  await reservaRepo.inserir({
    idCliente: await clienteId('47991110003'), dataHora: daqui(5 * DIA), numeroPessoas: 10,
    observacoes: 'Jantar de empresa.', idMesas: [await mesaId(7), await mesaId(4)],
  } as any)
  await reservaRepo.inserir({
    idCliente: await clienteId('47991110004'), dataHora: daqui(10 * DIA), numeroPessoas: 2,
    observacoes: null, idMesas: [await mesaId(6)],
  } as any)

  // RESERVAS PASSADAS (inseridas direto, pois o repositório recusa passado)
  const reservas = await colecao('reserva')
  const passadas: [string, number, number, string, string, number][] = [
    ['47991110005', 2 * DIA, 4, 'finalizada', 'Mesa perto da janela.', 2],
    ['47991110006', 6 * DIA, 2, 'cancelada', 'Cliente avisou que não poderia vir.', 5],
  ]
  for (const [tel, atras, pessoas, status, obs, mesa] of passadas) {
    await reservas.insertOne({
      _id: await proximoId('reserva'),
      id_cliente: Number(await clienteId(tel)),
      data_hora: new Date(Date.now() - atras),
      numero_pessoas: pessoas,
      status,
      observacoes: obs,
      id_mesas: [Number(await mesaId(mesa))],
    })
  }

  // PEDIDOS FECHADOS E PAGOS (histórico)
  // salão, mesa 2, com 10%, pago em dinheiro e PIX
  let ped = await abrirSalao(2, 'G001', '47991110005')
  await adicionar(ped, 'PRA01', 2)
  await adicionar(ped, 'BNA03', 2, 'Sem gelo')
  await adicionar(ped, 'SOB01', 1)
  await servirTudo(ped)
  await pedidoRepo.fechar(ped, true, 0)
  await pedidoRepo.inserirPagamento(ped, 'dinheiro' as any, 100)
  await pedidoRepo.inserirPagamento(ped, 'PIX' as any, arredondar((await totalDe(ped)) - 100))
  await recuarAbertura(ped, 2 * DIA)

  // salão, mesa 5, sem 10%, cartão
  ped = await abrirSalao(5, 'G002')
  await adicionar(ped, 'PRA03', 1)
  await adicionar(ped, 'BAL02', 1)
  await servirTudo(ped)
  await pedidoRepo.fechar(ped, false, 0)
  await pedidoRepo.inserirPagamento(ped, 'cartão de crédito' as any, await totalDe(ped))
  await recuarAbertura(ped, 1 * DIA)

  // delivery entregue e pago
  ped = await abrirDelivery('47991110007', 'Rua das Flores, 120, Centro', 8)
  await adicionar(ped, 'PRA04', 2)
  await adicionar(ped, 'BNA02', 2)
  await servirTudo(ped)
  await pedidoRepo.alterarStatusEntrega(ped, 'preparando' as any, 'saiu para entrega' as any)
  await pedidoRepo.alterarStatusEntrega(ped, 'saiu para entrega' as any, 'entregue' as any)
  await pedidoRepo.fechar(ped, false, 0)
  await pedidoRepo.inserirPagamento(ped, 'PIX' as any, await totalDe(ped))
  await recuarAbertura(ped, 3 * HORA)

  // pedido cancelado
  ped = await abrirSalao(6, 'G005')
  await adicionar(ped, 'ENT02', 1)
  await pedidoRepo.cancelar(ped)
  await recuarAbertura(ped, 4 * DIA)

  // PEDIDOS ABERTOS (aparecem na Cozinha e deixam mesas ocupadas)
  // mesa 3, itens em estados diferentes
  ped = await abrirSalao(3, 'G001')
  await adicionar(ped, 'ENT03', 1)
  await adicionar(ped, 'PRA02', 3, 'Uma sem pimenta')
  await adicionar(ped, 'BAL01', 3)
  const primeiro = (await (await colecao('pedido')).findOne({ _id: Number(ped) }))!.itens[0].id_item_pedido
  await cozinhaRepo.alterarStatus(String(primeiro), 'aguardando preparo' as any, 'em preparo' as any)

  // delivery em andamento
  ped = await abrirDelivery('47991110008', 'Av. Beira Rio, 450, apto 31', 6.5)
  await adicionar(ped, 'PRA01', 1)
  await adicionar(ped, 'SOB02', 1)

  console.log('Seed concluído.')
}

main()
  .catch((e) => {
    console.error('Erro no seed:', e)
    process.exitCode = 1
  })
  .finally(() => desconectarMongo())