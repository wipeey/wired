document.addEventListener('DOMContentLoaded', () => {
  const socket = io("http://localhost:3000", { transports: ['websocket'] });

  // Gestion des logs pour debug
  socket.on('connect',     () => console.log('✅ Socket connectée', socket.id));
  socket.on('disconnect',  r => console.log('❌ Socket déconnectée', r));
  socket.on('connect_error', e => console.error('⚠️ Échec connexion', e));

  // Éléments du DOM
  const loginScreen = document.getElementById('login-screen');
  const chatScreen  = document.getElementById('chat-screen');
  const userInput   = document.getElementById('user-input');
  const roomInput   = document.getElementById('room-input');
  const joinBtn     = document.getElementById('join-btn');

  const form     = document.getElementById('form');
  const input    = document.getElementById('input');
  const messages = document.getElementById('messages');

  let user, room;

  // Quand on clique sur « Rejoindre »
  joinBtn.addEventListener('click', () => {
    user = userInput.value.trim();
    room = roomInput.value.trim();
    if (!user || !room) {
      alert("Merci de remplir pseudo ET room.");
      return;
    }

    // On rejoint la room
    socket.emit('join', room);

    // On bascule l'affichage
    loginScreen.style.display = 'none';
    chatScreen.style.display  = 'flex';
  });

  // Envoi de message
  form.addEventListener('submit', e => {
    e.preventDefault();
    const msg = input.value.trim();
    if (!msg) return;
    socket.emit('chat message', { room, user, msg });
    input.value = '';
  });

  // Réception et affichage des messages
  socket.on('chat message', ({ user: u, msg }) => {
    const div = document.createElement('div');
    div.textContent = `${u}: ${msg}`;
    messages.appendChild(div);
    messages.scrollTop = messages.scrollHeight;
  });
});
