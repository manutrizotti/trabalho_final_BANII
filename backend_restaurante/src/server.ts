import 'dotenv/config'
import express from 'express'
import cors from 'cors'

import { ItemCardapioRepositoryPg } from './repositories/postgres/ItemCardapioRepositoryPg.js'
import { ItemCardapioRepositoryMongo } from './repositories/mongo/ItemCardapioRepositoryMongo.js'
import { ItemCardapioService } from './services/ItemCardapioService.js'
import { ItemCardapioController } from './controllers/ItemCardapioController.js'
import { criarCardapioRoutes } from './routes/cardapioRoutes.js'
import { MesaRepositoryPg } from './repositories/postgres/MesaRepositoryPg.js'
import { MesaRepositoryMongo } from './repositories/mongo/MesaRepositoryMongo.js'
import { MesaService } from './services/MesaService.js'
import { MesaController } from './controllers/MesaController.js'
import { criarMesaRoutes } from './routes/mesaRoutes.js'
import { ClienteRepositoryPg } from './repositories/postgres/ClienteRepositoryPg.js'
import { ClienteRepositoryMongo } from './repositories/mongo/ClienteRepositoryMongo.js'
import { ClienteService } from './services/ClienteService.js'
import { ClienteController } from './controllers/ClienteController.js'
import { criarClienteRoutes } from './routes/clienteRoutes.js'
import { GarcomRepositoryPg } from './repositories/postgres/GarcomRepositoryPg.js'
import { GarcomRepositoryMongo } from './repositories/mongo/GarcomRepositoryMongo.js'
import { GarcomService } from './services/GarcomService.js'
import { GarcomController } from './controllers/GarcomController.js'
import { criarGarcomRoutes } from './routes/garcomRoutes.js'
import { ReservaRepositoryPg } from './repositories/postgres/ReservaRepositoryPg.js'
import { ReservaRepositoryMongo } from './repositories/mongo/ReservaRepositoryMongo.js'
import { ReservaService } from './services/ReservaService.js'
import { ReservaController } from './controllers/ReservaController.js'
import { criarReservaRoutes } from './routes/reservaRoutes.js'
import { CozinhaRepositoryPg } from './repositories/postgres/CozinhaRepositoryPg.js'
import { CozinhaRepositoryMongo } from './repositories/mongo/CozinhaRepositoryMongo.js'
import { CozinhaService } from './services/CozinhaService.js'
import { CozinhaController } from './controllers/CozinhaController.js'
import { criarCozinhaRoutes } from './routes/cozinhaRoutes.js'
import { PedidoRepositoryPg } from './repositories/postgres/PedidoRepositoryPg.js'
import { PedidoRepositoryMongo } from './repositories/mongo/PedidoRepositoryMongo.js'
import { PedidoService } from './services/PedidoService.js'
import { PedidoController } from './controllers/PedidoController.js'
import { criarPedidoRoutes } from './routes/pedidoRoutes.js'
import { ArmazenamentoImagens, PASTA_UPLOADS } from './storage/ArmazenamentoImagens.js'
import { conectarMongo } from './db/mongo.js'

// DB=mongo (padrão) usa o MongoDB; DB=pg volta para o PostgreSQL
const usarMongo = (process.env.DB ?? 'mongo') === 'mongo'
if (usarMongo) {
  conectarMongo().catch((e) => {
    console.error('Falha ao conectar no MongoDB:', e.message)
    process.exit(1)
  })
}

const app = express()
app.use(cors())
app.use(express.json())
app.use('/uploads', express.static(PASTA_UPLOADS))

app.get('/api/saude', (_req, res) => {
  res.json({ ok: true })
})

// Cardápio: repository -> service -> controller -> rotas
const cardapioRepo = usarMongo ? new ItemCardapioRepositoryMongo() : new ItemCardapioRepositoryPg()
const cardapioService = new ItemCardapioService(cardapioRepo, new ArmazenamentoImagens())
const cardapioController = new ItemCardapioController(cardapioService)
app.use('/api/cardapio', criarCardapioRoutes(cardapioController))
// Exceção reserva
const reservaRepo = usarMongo ? new ReservaRepositoryMongo() : new ReservaRepositoryPg()
// Mesas: repository -> service -> controller -> rotas
const mesaRepo = usarMongo ? new MesaRepositoryMongo() : new MesaRepositoryPg()
const mesaService = new MesaService(mesaRepo, reservaRepo)
const mesaController = new MesaController(mesaService)
app.use('/api/mesas', criarMesaRoutes(mesaController))
// Clientes: repository -> service -> controller -> rotas
const clienteRepo = usarMongo ? new ClienteRepositoryMongo() : new ClienteRepositoryPg()
const clienteService = new ClienteService(clienteRepo)
const clienteController = new ClienteController(clienteService)
app.use('/api/clientes', criarClienteRoutes(clienteController))
// Garçons: repository -> service -> controller -> rotas
const garcomRepo = usarMongo ? new GarcomRepositoryMongo() : new GarcomRepositoryPg()
const garcomService = new GarcomService(garcomRepo)
const garcomController = new GarcomController(garcomService)
app.use('/api/garcons', criarGarcomRoutes(garcomController))
// Reservas: repository -> service (usa mesas e clientes) -> controller -> rotas
const reservaService = new ReservaService(reservaRepo, mesaRepo, clienteRepo)
const reservaController = new ReservaController(reservaService)
app.use('/api/reservas', criarReservaRoutes(reservaController))
// Cozinha: repository -> service -> controller -> rotas
const cozinhaRepo = usarMongo ? new CozinhaRepositoryMongo() : new CozinhaRepositoryPg()
const cozinhaService = new CozinhaService(cozinhaRepo)
const cozinhaController = new CozinhaController(cozinhaService)
app.use('/api/cozinha', criarCozinhaRoutes(cozinhaController))
// Pedidos: repository -> service (usa mesas, garçons, clientes, reservas e cardápio) -> controller -> rotas
const pedidoRepo = usarMongo ? new PedidoRepositoryMongo() : new PedidoRepositoryPg()
const pedidoService = new PedidoService(
  pedidoRepo,
  mesaRepo,
  garcomRepo,
  clienteRepo,
  reservaRepo,
  cardapioRepo,
)
const pedidoController = new PedidoController(pedidoService)
app.use('/api/pedidos', criarPedidoRoutes(pedidoController))

const porta = Number(process.env.PORT) || 3000
app.listen(porta, () => console.log(`API rodando na porta ${porta}`))