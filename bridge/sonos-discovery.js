import dgram from 'node:dgram';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAllLocalLanIps, getLocalLanIp } from './network.js';
import { getZoneGroupState, getGroupVolume, getGroupMute, getTransportInfo, extractTag } from './sonos-upnp.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const KNOWN_SPEAKERS_FILE = path.join(__dirname, 'known-speakers.json');

const SSDP_ADDRESS = '239.255.255.250';
const SSDP_PORT = 1900;
const SONOS_SEARCH_TARGET = 'urn:schemas-upnp-org:device:ZonePlayer:1';

function loadKnownSpeakerIps() {
  try {
    const raw = fs.readFileSync(KNOWN_SPEAKERS_FILE, 'utf8');
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip)) : [];
  } catch {
    return [];
  }
}

function saveKnownSpeakerIps(ips) {
  try {
    const unique = Array.from(new Set(ips.filter((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip))));
    if (unique.length > 0) {
      fs.writeFileSync(KNOWN_SPEAKERS_FILE, JSON.stringify(unique, null, 2), 'utf8');
    }
  } catch {
    // ignore disk cache write errors
  }
}

/**
 * Parse ZoneGroupState XML into normalized households, groups, and visible rooms.
 */
export function parseZoneGroupState(zoneGroupXml, householdId = 'local') {
  const groups = [];
  if (!zoneGroupXml) return groups;

  const groupRegex = /<ZoneGroup\s+([^>]+)>([\s\S]*?)<\/ZoneGroup>/gi;
  let groupMatch;

  while ((groupMatch = groupRegex.exec(zoneGroupXml)) !== null) {
    const groupAttrs = parseXmlAttributes(groupMatch[1]);
    const innerXml = groupMatch[2];
    const coordinatorUuid = groupAttrs.Coordinator || '';
    const groupId = groupAttrs.ID || coordinatorUuid;

    const members = [];
    const memberRegex = /<ZoneGroupMember\s+([^>]+?)(?:\/>|>([\s\S]*?)<\/ZoneGroupMember>)/gi;
    let memberMatch;

    while ((memberMatch = memberRegex.exec(innerXml)) !== null) {
      const attrs = parseXmlAttributes(memberMatch[1]);
      // Skip bonded surrounds, subs, stereo-pair secondary channels, and Boosts
      if (attrs.Invisible === '1' || attrs.IsZoneBridge === '1') continue;

      const ip = extractIpFromLocation(attrs.Location || '');
      if (!ip) continue;

      members.push({
        uuid: attrs.UUID || '',
        name: attrs.ZoneName || 'Sonos Speaker',
        ip,
        location: attrs.Location || `http://${ip}:1400/xml/device_description.xml`,
        isCoordinator: attrs.UUID === coordinatorUuid,
        isStereoPair: Boolean(attrs.ChannelMapSet && attrs.ChannelMapSet.includes(';')),
        softwareVersion: attrs.SWGen || '',
      });
    }

    if (members.length === 0) continue;

    const coordinator = members.find((m) => m.isCoordinator) || members[0];
    const displayName =
      members.length === 1
        ? coordinator.name
        : `${coordinator.name} + ${members.length - 1}`;

    groups.push({
      id: groupId,
      householdId,
      coordinatorUuid: coordinator.uuid,
      coordinatorIp: coordinator.ip,
      coordinatorName: coordinator.name,
      name: displayName,
      members,
    });
  }

  groups.sort((a, b) => a.name.localeCompare(b.name));
  return groups;
}

export function parseXmlAttributes(attrString = '') {
  const attrs = {};
  const regex = /(\w+)="([^"]*)"/g;
  let match;
  while ((match = regex.exec(attrString)) !== null) {
    attrs[match[1]] = match[2]
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'");
  }
  return attrs;
}

export function extractIpFromLocation(location = '') {
  const match = location.match(/https?:\/\/([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)/i);
  return match ? match[1] : null;
}

/**
 * Send SSDP M-SEARCH packets out of EVERY local IPv4 interface to find Sonos ZonePlayers.
 */
export function discoverSonosIpsViaSsdp(timeoutMs = 2000) {
  return new Promise((resolve) => {
    const found = new Map(); // ip -> { ip, location, household }
    const lanIps = getAllLocalLanIps().map((x) => x.address);
    const bindTargets = lanIps.length > 0 ? lanIps : ['0.0.0.0'];
    const sockets = [];

    const finish = () => {
      for (const s of sockets) {
        try {
          s.close();
        } catch {
          // already closed
        }
      }
      resolve(Array.from(found.values()));
    };

    const timer = setTimeout(finish, timeoutMs);

    const packet = Buffer.from(
      [
        'M-SEARCH * HTTP/1.1',
        `HOST: ${SSDP_ADDRESS}:${SSDP_PORT}`,
        'MAN: "ssdp:discover"',
        'MX: 2',
        `ST: ${SONOS_SEARCH_TARGET}`,
        '',
        '',
      ].join('\r\n')
    );

    for (const bindIp of bindTargets) {
      const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sockets.push(socket);

      socket.on('error', () => {
        try {
          socket.close();
        } catch {
          // ignore
        }
      });

      socket.on('message', (msg, rinfo) => {
        const text = msg.toString('utf8');
        if (!/sonos|ZonePlayer/i.test(text)) return;

        const locMatch = text.match(/^LOCATION:\s*(.+)$/im);
        const hhMatch = text.match(/^X-RINCON-HOUSEHOLD:\s*(.+)$/im);
        const location = locMatch ? locMatch[1].trim() : `http://${rinfo.address}:1400/xml/device_description.xml`;
        const ip = extractIpFromLocation(location) || rinfo.address;
        const household = hhMatch ? hhMatch[1].trim() : 'default';

        if (!found.has(ip)) {
          found.set(ip, { ip, location, household });
        }
      });

      socket.bind(0, bindIp === '0.0.0.0' ? undefined : bindIp, () => {
        try {
          socket.setBroadcast(true);
          socket.setMulticastTTL(4);
          if (bindIp !== '0.0.0.0') {
            socket.setMulticastInterface(bindIp);
          }
        } catch {
          // ignore if interface rejects multicast options
        }

        const sendProbe = () => {
          try {
            socket.send(packet, 0, packet.length, SSDP_PORT, SSDP_ADDRESS);
          } catch {
            // ignore
          }
        };

        sendProbe();
        setTimeout(sendProbe, 350);
      });
    }

    // Safety guard if no sockets could bind
    if (sockets.length === 0) {
      clearTimeout(timer);
      finish();
    }
  });
}

function checkTcpPort1400(ip, timeoutMs = 350) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let settled = false;
    const done = (open) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(open ? ip : null);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
    sock.connect(1400, ip);
  });
}

/**
 * Fast TCP port 1400 fallback sweep on the active local /24 subnet (<500ms).
 * Finds Sonos speakers even when Wi-Fi routers drop UDP SSDP multicast packets.
 */
export async function discoverSonosIpsViaLanSweep() {
  const localIp = getLocalLanIp();
  const parts = localIp.split('.');
  if (parts.length !== 4 || localIp === '127.0.0.1') return [];
  const prefix = `${parts[0]}.${parts[1]}.${parts[2]}`;
  const ownLastOctet = Number(parts[3]);

  const ips = [];
  for (let i = 1; i <= 254; i++) {
    if (i !== ownLastOctet) ips.push(`${prefix}.${i}`);
  }

  const hits = [];
  const batchSize = 64;
  for (let i = 0; i < ips.length; i += batchSize) {
    const batch = ips.slice(i, i + batchSize);
    const results = await Promise.all(batch.map((ip) => checkTcpPort1400(ip, 350)));
    for (const hit of results) {
      if (hit) hits.push({ ip: hit, household: 'default' });
    }
    // Once we hit even one Sonos speaker, ZoneGroupTopology discovers the entire household!
    if (hits.length > 0) break;
  }
  return hits;
}

/**
 * Fetches device metadata (room name, model, household) directly from a speaker IP.
 */
export async function probeSonosSpeaker(ip, timeoutMs = 3500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`http://${ip}:1400/xml/device_description.xml`, {
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const xml = await res.text();
    const roomName = extractTag(xml, 'roomName') || extractTag(xml, 'friendlyName') || `Sonos (${ip})`;
    const modelName = extractTag(xml, 'modelName') || 'Sonos';
    const udn = (extractTag(xml, 'UDN') || '').replace(/^uuid:/i, '');
    return { ip, roomName, modelName, uuid: udn };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Discovers all Sonos households, groups, and speakers (merging SSDP + manual seed IPs).
 */
export async function discoverSonosTopology(manualIps = []) {
  const ssdpDevices = await discoverSonosIpsViaSsdp(1800);
  const seedMap = new Map();

  for (const dev of ssdpDevices) {
    seedMap.set(dev.ip, dev.household || 'default');
  }
  for (const ip of manualIps) {
    const trimmed = String(ip || '').trim();
    if (/^\d+\.\d+\.\d+\.\d+$/.test(trimmed) && !seedMap.has(trimmed)) {
      seedMap.set(trimmed, 'manual');
    }
  }
  // Include previously discovered speaker IPs as instant TCP fallback seeds
  for (const ip of loadKnownSpeakerIps()) {
    if (!seedMap.has(ip)) {
      seedMap.set(ip, 'cached');
    }
  }

  // If SSDP and cached seeds came up empty, do a fast TCP :1400 sweep of the local /24 subnet
  if (seedMap.size === 0) {
    const sweepHits = await discoverSonosIpsViaLanSweep();
    for (const hit of sweepHits) {
      seedMap.set(hit.ip, hit.household);
    }
  }

  const households = new Map(); // householdId -> { id, groups: Map<groupId, group> }
  const queriedHouseholds = new Set();

  for (const [ip, householdHint] of seedMap.entries()) {
    if (queriedHouseholds.has(householdHint) && householdHint !== 'default' && householdHint !== 'manual') {
      continue;
    }

    try {
      const zoneStateXml = await getZoneGroupState(ip);
      const parsedGroups = parseZoneGroupState(zoneStateXml, householdHint);
      if (parsedGroups.length > 0) {
        queriedHouseholds.add(householdHint);
        const hhKey = householdHint === 'manual' ? 'default' : householdHint;
        if (!households.has(hhKey)) {
          households.set(hhKey, new Map());
        }
        const hhGroups = households.get(hhKey);
        for (const group of parsedGroups) {
          hhGroups.set(group.coordinatorUuid || group.id, group);
        }
      }
    } catch {
      // Fallback: probe device_description.xml directly if ZoneGroupTopology fails
      try {
        const info = await probeSonosSpeaker(ip);
        const hhKey = 'default';
        if (!households.has(hhKey)) households.set(hhKey, new Map());
        const hhGroups = households.get(hhKey);
        if (!hhGroups.has(info.uuid || ip)) {
          hhGroups.set(info.uuid || ip, {
            id: info.uuid || ip,
            householdId: hhKey,
            coordinatorUuid: info.uuid || ip,
            coordinatorIp: ip,
            coordinatorName: info.roomName,
            name: info.roomName,
            modelName: info.modelName,
            members: [
              {
                uuid: info.uuid || ip,
                name: info.roomName,
                ip,
                isCoordinator: true,
                modelName: info.modelName,
              },
            ],
          });
        }
      } catch {
        // unreachable manual IP
      }
    }
  }

  // Enrich each discovered group with live volume, mute, and transport state
  const allGroups = [];
  for (const [hhId, groupMap] of households.entries()) {
    for (const group of groupMap.values()) {
      const [volume, muted, transport] = await Promise.all([
        getGroupVolume(group.coordinatorIp).catch(() => 30),
        getGroupMute(group.coordinatorIp).catch(() => false),
        getTransportInfo(group.coordinatorIp).catch(() => ({ state: 'STOPPED' })),
      ]);

      allGroups.push({
        ...group,
        householdId: hhId,
        volume,
        muted,
        transportState: transport.state,
      });
    }
  }

  allGroups.sort((a, b) => a.name.localeCompare(b.name));
  if (allGroups.length > 0) {
    saveKnownSpeakerIps(allGroups.map((g) => g.coordinatorIp));
  }

  // Also expose a flat list of every visible room (for AirPlay-style multi-room selection)
  const rooms = [];
  for (const group of allGroups) {
    for (const member of group.members) {
      rooms.push({
        uuid: member.uuid,
        name: member.name,
        ip: member.ip,
        groupId: group.id,
        householdId: group.householdId,
        coordinatorUuid: group.coordinatorUuid,
        coordinatorIp: group.coordinatorIp,
        isCoordinator: member.isCoordinator,
        isStereoPair: Boolean(member.isStereoPair),
        groupSize: group.members.length,
        volume: group.volume,
        muted: group.muted,
        transportState: group.transportState,
      });
    }
  }
  rooms.sort((a, b) => a.name.localeCompare(b.name));

  return {
    households: Array.from(households.keys()),
    groups: allGroups,
    rooms,
    discoveredAt: Date.now(),
  };
}
