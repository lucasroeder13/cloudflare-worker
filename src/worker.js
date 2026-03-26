function corsHeaders() {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "content-type"
  };
}

function withCors(response) {
  const headers = new Headers(response.headers);
  const cors = corsHeaders();
  Object.entries(cors).forEach(([key, value]) => headers.set(key, value));
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json",
      ...corsHeaders()
    }
  });
}

function createRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i += 1) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function parseBody(request) {
  return request.json().catch(() => ({}));
}

export class AppStateDO {
  constructor(state) {
    this.state = state;
    this.rooms = new Map();
    this.inboxByPeer = new Map();
    this.friendRequestsByTarget = new Map();
    this.friendships = new Map();
    this.peerNames = new Map();
    this.ready = this.loadFromStorage();
  }

  async loadFromStorage() {
    const snapshot = await this.state.storage.get("snapshot");
    if (!snapshot || typeof snapshot !== "object") {
      return;
    }

    const roomEntries = Object.entries(snapshot.rooms || {});
    this.rooms = new Map(
      roomEntries.map(([roomCode, room]) => [
        roomCode,
        {
          roomCode,
          hostPeerId: String(room.hostPeerId || ""),
          memberPeerIds: new Set(Array.isArray(room.memberPeerIds) ? room.memberPeerIds : []),
          createdAt: Number(room.createdAt || Date.now())
        }
      ])
    );

    this.inboxByPeer = new Map(
      Object.entries(snapshot.inboxByPeer || {}).map(([peerId, messages]) => [
        peerId,
        Array.isArray(messages) ? messages : []
      ])
    );

    this.friendRequestsByTarget = new Map(
      Object.entries(snapshot.friendRequestsByTarget || {}).map(([peerId, requests]) => [
        peerId,
        Array.isArray(requests) ? requests : []
      ])
    );

    this.friendships = new Map(
      Object.entries(snapshot.friendships || {}).map(([peerId, friendIds]) => [
        peerId,
        new Set(Array.isArray(friendIds) ? friendIds : [])
      ])
    );

    this.peerNames = new Map(Object.entries(snapshot.peerNames || {}));
  }

  async saveToStorage() {
    const roomsObj = {};
    for (const [roomCode, room] of this.rooms.entries()) {
      roomsObj[roomCode] = {
        roomCode: room.roomCode,
        hostPeerId: room.hostPeerId,
        memberPeerIds: [...room.memberPeerIds],
        createdAt: room.createdAt
      };
    }

    const inboxObj = {};
    for (const [peerId, messages] of this.inboxByPeer.entries()) {
      inboxObj[peerId] = messages;
    }

    const friendRequestsObj = {};
    for (const [peerId, requests] of this.friendRequestsByTarget.entries()) {
      friendRequestsObj[peerId] = requests;
    }

    const friendshipsObj = {};
    for (const [peerId, friends] of this.friendships.entries()) {
      friendshipsObj[peerId] = [...friends];
    }

    const peerNamesObj = {};
    for (const [peerId, displayName] of this.peerNames.entries()) {
      peerNamesObj[peerId] = displayName;
    }

    await this.state.storage.put("snapshot", {
      rooms: roomsObj,
      inboxByPeer: inboxObj,
      friendRequestsByTarget: friendRequestsObj,
      friendships: friendshipsObj,
      peerNames: peerNamesObj
    });
  }

  ensureFriendSet(peerId) {
    if (!this.friendships.has(peerId)) {
      this.friendships.set(peerId, new Set());
    }
    return this.friendships.get(peerId);
  }

  pushSignal(message) {
    if (!this.inboxByPeer.has(message.toPeerId)) {
      this.inboxByPeer.set(message.toPeerId, []);
    }
    this.inboxByPeer.get(message.toPeerId).push(message);
  }

  createUniqueRoomCode() {
    const maxAttempts = 10;
    for (let i = 0; i < maxAttempts; i += 1) {
      const candidate = createRoomCode();
      if (!this.rooms.has(candidate)) {
        return candidate;
      }
    }
    return "";
  }

  async fetch(request) {
    await this.ready;

    if (request.method === "OPTIONS") {
      return json({ ok: true });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/api/room/create" && request.method === "POST") {
      const body = await parseBody(request);
      const peerId = String(body.peerId || "").trim();
      const displayName = String(body.displayName || "Spotify Friend").trim();
      if (!peerId) {
        return json({ error: "peerId required" }, 400);
      }

      const roomCode = this.createUniqueRoomCode();
      if (!roomCode) {
        return json({ error: "unable to create room" }, 503);
      }

      this.rooms.set(roomCode, {
        roomCode,
        hostPeerId: peerId,
        memberPeerIds: new Set([peerId]),
        createdAt: Date.now()
      });
      this.peerNames.set(peerId, displayName || "Spotify Friend");
      await this.saveToStorage();

      return json({ roomCode });
    }

    if (path === "/api/room/join" && request.method === "POST") {
      const body = await parseBody(request);
      const roomCode = String(body.roomCode || "").trim().toUpperCase();
      const peerId = String(body.peerId || "").trim();
      const displayName = String(body.displayName || "Spotify Friend").trim();

      if (!roomCode) {
        return json({ error: "roomCode required" }, 400);
      }

      const room = this.rooms.get(roomCode);
      if (!room) {
        return json({ error: "room not found" }, 404);
      }

      if (!peerId) {
        return json({ error: "peerId required" }, 400);
      }

      room.memberPeerIds.add(peerId);
      this.peerNames.set(peerId, displayName || "Spotify Friend");
      await this.saveToStorage();
      return json({ roomCode, hostPeerId: room.hostPeerId });
    }

    if (path === "/api/signal/send" && request.method === "POST") {
      const body = await parseBody(request);
      const toPeerId = String(body.toPeerId || "").trim();
      const fromPeerId = String(body.fromPeerId || "").trim();
      const roomCode = String(body.roomCode || "").trim().toUpperCase();
      const type = String(body.type || "").trim();

      if (!toPeerId || !fromPeerId || !type) {
        return json({ error: "invalid signal payload" }, 400);
      }

      this.pushSignal({
        toPeerId,
        fromPeerId,
        roomCode,
        type,
        payload: body.payload ?? null,
        ts: Date.now()
      });
      await this.saveToStorage();
      return json({ ok: true });
    }

    if (path === "/api/signal/poll" && request.method === "GET") {
      const peerId = String(url.searchParams.get("peerId") || "").trim();
      if (!peerId) {
        return json({ error: "peerId required" }, 400);
      }

      const items = this.inboxByPeer.get(peerId) || [];
      this.inboxByPeer.set(peerId, []);
      await this.saveToStorage();
      return json({ messages: items });
    }

    if (path === "/api/friends/request" && request.method === "POST") {
      const body = await parseBody(request);
      const fromPeerId = String(body.fromPeerId || "").trim();
      const fromDisplayName = String(body.fromDisplayName || "Spotify Friend").trim();
      const toPeerId = String(body.toPeerId || "").trim();

      if (!fromPeerId || !toPeerId) {
        return json({ error: "fromPeerId and toPeerId required" }, 400);
      }

      if (!this.friendRequestsByTarget.has(toPeerId)) {
        this.friendRequestsByTarget.set(toPeerId, []);
      }

      const existing = this.friendRequestsByTarget
        .get(toPeerId)
        .find((x) => x.peerId === fromPeerId);

      if (!existing) {
        this.friendRequestsByTarget.get(toPeerId).push({
          peerId: fromPeerId,
          displayName: fromDisplayName || "Spotify Friend"
        });
      }

      this.peerNames.set(fromPeerId, fromDisplayName || "Spotify Friend");
      await this.saveToStorage();
      return json({ ok: true });
    }

    if (path === "/api/friends/incoming" && request.method === "GET") {
      const peerId = String(url.searchParams.get("peerId") || "").trim();
      if (!peerId) {
        return json({ error: "peerId required" }, 400);
      }

      return json({ incoming: this.friendRequestsByTarget.get(peerId) || [] });
    }

    if (path === "/api/friends/accept" && request.method === "POST") {
      const body = await parseBody(request);
      const toPeerId = String(body.toPeerId || "").trim();
      const fromPeerId = String(body.fromPeerId || "").trim();

      if (!toPeerId || !fromPeerId) {
        return json({ error: "toPeerId and fromPeerId required" }, 400);
      }

      const incoming = this.friendRequestsByTarget.get(toPeerId) || [];
      this.friendRequestsByTarget.set(
        toPeerId,
        incoming.filter((x) => x.peerId !== fromPeerId)
      );

      this.ensureFriendSet(toPeerId).add(fromPeerId);
      this.ensureFriendSet(fromPeerId).add(toPeerId);
      await this.saveToStorage();
      return json({ ok: true });
    }

    if (path === "/api/friends/list" && request.method === "GET") {
      const peerId = String(url.searchParams.get("peerId") || "").trim();
      if (!peerId) {
        return json({ error: "peerId required" }, 400);
      }

      const list = [...this.ensureFriendSet(peerId)].map((friendPeerId) => {
        const activeRoom = [...this.rooms.values()].find((room) => room.hostPeerId === friendPeerId);
        return {
          peerId: friendPeerId,
          displayName: this.peerNames.get(friendPeerId) || "Spotify Friend",
          status: activeRoom ? "online" : "offline"
        };
      });

      return json({ friends: list });
    }

    if (path === "/api/friends/join-room" && request.method === "POST") {
      const body = await parseBody(request);
      const requesterPeerId = String(body.requesterPeerId || "").trim();
      const friendPeerId = String(body.friendPeerId || "").trim();

      if (!requesterPeerId || !friendPeerId) {
        return json({ error: "requesterPeerId and friendPeerId required" }, 400);
      }

      const isFriend = this.ensureFriendSet(requesterPeerId).has(friendPeerId);
      if (!isFriend) {
        return json({ error: "friendship required" }, 403);
      }

      const room = [...this.rooms.values()].find((x) => x.hostPeerId === friendPeerId);
      if (!room) {
        return json({ error: "friend is not hosting a room" }, 404);
      }

      return json({ roomCode: room.roomCode });
    }

    return json({ error: "not found" }, 404);
  }
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: corsHeaders()
      });
    }

    if (!env.APP_STATE) {
      return json({ error: "APP_STATE Durable Object binding missing" }, 500);
    }

    try {
      const id = env.APP_STATE.idFromName("global-state");
      const stub = env.APP_STATE.get(id);
      const response = await stub.fetch(request);
      return withCors(response);
    } catch (error) {
      const message = error instanceof Error ? error.message : "internal error";
      return json({ error: message }, 500);
    }
  }
};
