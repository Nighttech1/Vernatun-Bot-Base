/** Loaded before offline audit tests. Accidental real network access fails closed. */
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import dgram from 'node:dgram';
import {syncBuiltinESMExports} from 'node:module';
const denied = () => { throw new Error('Command audit forbids real network/Telegram traffic'); };
http.request = denied; http.get = denied;
https.request = denied; https.get = denied;
net.connect = denied; net.createConnection = denied;
net.Socket.prototype.connect = denied;
tls.connect = denied;
dgram.createSocket = denied;
globalThis.fetch = async () => denied();
syncBuiltinESMExports();
