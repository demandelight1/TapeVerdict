const socketEndpoint = getSocketEndpoint();

new WebSocket("wss://socket.example/live?access_token=must-not-be-saved");
new WebSocket("ws://socket.example/events");
new WebSocket(socketEndpoint);

new RTCPeerConnection();
new RTCPeerConnection({
  iceServers: [
    { urls: ["stun:stun.example:3478"] },
    { urls: ["turn:alice:secret@relay.example:3478?transport=udp"], username: "alice", credential: "must-not-be-saved" },
  ],
});
