// server.js
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// maps socket.id → username
const socketUserMap = {};
// maps roomName → array of socket.id
const rooms = {};

app.use(express.static(__dirname + '/public'));

io.on('connection', socket => {
  console.log('🔌 Connexion:', socket.id);

  // 1) On rejoint une room en envoyant { room, user }
  socket.on('join', ({ room, user }) => {
    socket.join(room);
    // Mémorise le pseudo
    socketUserMap[socket.id] = user;

    // Initialise la room si elle n'existe pas
    if (!rooms[room]) rooms[room] = [];
    // Ajoute le socket.id s'il n'est pas déjà présent
    if (!rooms[room].includes(socket.id)) {
      rooms[room].push(socket.id);
    }

    // Prépare la liste des pseudos à renvoyer
    const userList = rooms[room].map(id => socketUserMap[id]);
    io.to(room).emit('user list', userList);

    console.log(`➡️ ${user} (${socket.id}) a rejoint la room ${room}`);
  });

  // Envoi de message
  socket.on('chat message', ({ room, user, msg }) => {
    console.log(`💬 [${room}] ${user}: ${msg}`);
    io.to(room).emit('chat message', { user, msg });
  });

  // Indicateur de frappe
  socket.on('typing', ({ room, user }) => {
    socket.to(room).emit('typing', user);
  });

  // 2) À la déconnexion, on enlève le socket.id des rooms
  socket.on('disconnecting', () => {
    for (const room of socket.rooms) {
      if (rooms[room]) {
        // Retire l'id de la room
        rooms[room] = rooms[room].filter(id => id !== socket.id);
        // Émet à la room la nouvelle liste, toujours mappée en pseudos
        const userList = rooms[room].map(id => socketUserMap[id]);
        io.to(room).emit('user list', userList);
      }
    }
    console.log('❌ Déconnexion:', socketUserMap[socket.id] || socket.id);
    // Nettoyage
    delete socketUserMap[socket.id];
  });
});

const PORT = 3000;
server.listen(PORT, () => {
  console.log(`🚀 Serveur lancé sur http://localhost:${PORT}`);
});
