// server.js
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// Servir les fichiers statiques
app.use(express.static(__dirname + '/public'));

// Gérer les connexions Socket.io
io.on('connection', socket => {
  console.log('🔌 Nouvel utilisateur connecté');

  // Rejoindre une room privée
  socket.on('join', room => {
    socket.join(room);
    console.log(`➡️ Utilisateur a rejoint la room ${room}`);
  });

  // Réception d'un message -> broadcast dans la même room
  socket.on('chat message', ({ room, user, msg }) => {
    io.to(room).emit('chat message', { user, msg });
  });

  socket.on('disconnect', () => {
    console.log('❌ Utilisateur déconnecté');
  });
});

// Démarrer le serveur sur le port 3000
const PORT = 3000;
server.listen(PORT, () => {
  console.log(`🚀 Serveur lancé sur http://localhost:${PORT}`);
});
