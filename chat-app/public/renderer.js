// public/renderer.js
document.addEventListener('DOMContentLoaded', () => {
  // Récupère user et room depuis l'URL
  const params = new URLSearchParams(window.location.search);
  const currentUser = params.get('user');
  const currentRoom = params.get('room');
  if (!currentUser || !currentRoom) {
    // Pas de params ? On redirige vers la page de login
    window.location.href = 'login.html';
    return;
  }

  const socket = io('http://localhost:3000', { transports: ['websocket'] });

  // DOM elems
  const userCountEl = document.getElementById('userCount');
  const userListEl  = document.getElementById('userList');
  const messagesEl  = document.getElementById('chatMessages');
  const typingEl    = document.getElementById('typingIndicator');
  const msgInput    = document.getElementById('messageInput');
  const sendBtn     = document.getElementById('sendBtn');

  // 1) Rejoindre la room
  socket.emit('join', { room: currentRoom, user: currentUser });
  addSystemMessage(`Vous avez rejoint « ${currentRoom} »`);

  // 2) Mise à jour de la liste d'utilisateurs
  socket.on('user list', list => {
    userCountEl.textContent = list.length;
    userListEl.innerHTML = '';
    list.forEach(username => {
      const item = document.createElement('div');
      item.className = 'user-item';
      const avatar = document.createElement('div');
      avatar.className = 'user-avatar';
      avatar.textContent = username.charAt(0).toUpperCase();
      const name = document.createElement('div');
      name.className = 'user-name';
      name.textContent = username;
      const dot = document.createElement('div');
      dot.className = 'online-dot';
      item.append(avatar, name, dot);
      userListEl.appendChild(item);
    });
  });

  // 3) Envoi de message
  function sendMessage() {
    const msg = msgInput.value.trim();
    if (!msg) return;
    socket.emit('chat message', { room: currentRoom, user: currentUser, msg });
    addMessage(currentUser, msg, true);
    msgInput.value = '';
  }
  sendBtn.addEventListener('click', sendMessage);
  msgInput.addEventListener('keypress', e => {
    if (e.key === 'Enter') sendMessage();
    else socket.emit('typing', { room: currentRoom, user: currentUser });
  });

  // 4) Réception des messages
  socket.on('chat message', ({ user, msg }) => {
    if (user !== currentUser) addMessage(user, msg, false);
  });

  // 5) Indicateur de saisie
  socket.on('typing', user => {
    typingEl.textContent = `${user} écrit…`;
    typingEl.style.display = 'block';
    setTimeout(() => typingEl.style.display = 'none', 1500);
  });

  // Utilitaires
  function addMessage(username, text, own) {
    const el = document.createElement('div');
    el.className = `message${own ? ' own' : ''}`;
    const time = new Date().toLocaleTimeString('fr-FR', {
      hour: '2-digit', minute: '2-digit'
    });
    el.innerHTML = `
      <div class="message-header">${username} • ${time}</div>
      <div class="message-bubble">${text}</div>
    `;
    messagesEl.appendChild(el);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }
  function addSystemMessage(text) {
    const el = document.createElement('div');
    el.className = 'message system';
    el.innerHTML = `
      <div class="message-header">système</div>
      <div class="message-bubble">${text}</div>
    `;
    messagesEl.appendChild(el);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }
});
