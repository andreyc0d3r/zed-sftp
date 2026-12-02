"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SftpClient = void 0;
const ssh2_sftp_client_1 = __importDefault(require("ssh2-sftp-client"));
const path = __importStar(require("path"));
const fs = __importStar(require("fs"));
const node_child_process_1 = require("node:child_process");
async function resolveEndpoint(host, port) {
    const direct = { host, port: port ?? 22 };
    // Host tokens can be expanded by Match exec directives in the user's SSH config.
    if (!/^[a-zA-Z0-9_.:][a-zA-Z0-9_.:%-]*$/.test(host))
        return direct;
    const ssh = process.platform === 'win32'
        ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe')
        : 'ssh';
    let stdout;
    try {
        stdout = await new Promise((resolve, reject) => {
            (0, node_child_process_1.execFile)(ssh, ['-G', '--', host], { timeout: 5000, windowsHide: true }, (error, output) => {
                if (error)
                    reject(error);
                else
                    resolve(output);
            });
        });
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return direct;
        throw new Error(`OpenSSH could not resolve the configuration for ${host}`);
    }
    const hostname = /^hostname[ \t]+(\S+)[ \t]*\r?$/im.exec(stdout)?.[1];
    const sshPort = Number(/^port[ \t]+(\d+)[ \t]*\r?$/im.exec(stdout)?.[1]);
    if (!hostname || !Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65535) {
        throw new Error(`Invalid endpoint in OpenSSH configuration for ${host}`);
    }
    return { host: hostname, port: port ?? sshPort };
}
class SftpClient {
    constructor(config, connection, configManager) {
        this.isConnected = false;
        this.connectPromise = null;
        this.reconnectPromise = null;
        this.client = new ssh2_sftp_client_1.default();
        this.config = config;
        this.connection = connection;
        this.configManager = configManager;
        this.client.on('close', () => this.markDisconnected('closed'));
        this.client.on('end', () => this.markDisconnected('ended'));
        this.client.on('error', (error) => this.markDisconnected('failed', error));
    }
    async updateConfig(config) {
        if (JSON.stringify(config) === JSON.stringify(this.config)) {
            return;
        }
        await this.disconnect();
        this.config = config;
    }
    markDisconnected(event, error) {
        const wasConnected = this.isConnected;
        this.isConnected = false;
        if (wasConnected) {
            const detail = error instanceof Error ? `: ${error.message}` : '';
            this.connection.console.warn(`SFTP connection ${event}${detail}`);
        }
    }
    async connect() {
        if (this.isConnected) {
            return;
        }
        if (this.connectPromise) {
            return this.connectPromise;
        }
        this.connectPromise = this.establishConnection();
        try {
            await this.connectPromise;
        }
        finally {
            this.connectPromise = null;
        }
    }
    async establishConnection() {
        try {
            const connectConfig = {
                ...await resolveEndpoint(this.config.host, this.config.port),
                username: this.config.username,
            };
            // Handle authentication
            if (this.config.password) {
                connectConfig.password = this.config.password;
            }
            else if (this.config.privateKeyPath) {
                const keyPath = this.config.privateKeyPath.replace('~', process.env.HOME || '');
                connectConfig.privateKey = fs.readFileSync(keyPath);
                if (this.config.passphrase) {
                    connectConfig.passphrase = this.config.passphrase;
                }
            }
            else if (this.config.agent) {
                if (this.config.agent === '$SSH_AUTH_SOCK') {
                    if (!process.env.SSH_AUTH_SOCK) {
                        throw new Error('SSH agent authentication requires SSH_AUTH_SOCK to be set in Zed\'s environment');
                    }
                    connectConfig.agent = process.env.SSH_AUTH_SOCK;
                }
                else {
                    connectConfig.agent = this.config.agent;
                }
            }
            // Connection timeout
            if (this.config.connectTimeout) {
                connectConfig.readyTimeout = this.config.connectTimeout;
            }
            if (this.config.keepalive && this.config.keepalive > 0) {
                connectConfig.keepaliveInterval = this.config.keepalive;
            }
            await this.client.connect(connectConfig);
            this.isConnected = true;
            this.connection.console.log(`Connected to ${this.config.host}`);
        }
        catch (error) {
            this.isConnected = false;
            throw new Error(`Failed to connect to SFTP server: ${error}`);
        }
    }
    async disconnect() {
        this.isConnected = false;
        try {
            await this.client.end();
        }
        catch (error) {
            this.connection.console.warn(`Failed to close SFTP connection cleanly: ${error}`);
        }
    }
    isConnectionFailure(error) {
        if (!this.isConnected) {
            return true;
        }
        const code = typeof error === 'object' && error !== null && 'code' in error
            ? String(error.code)
            : '';
        const message = error instanceof Error ? error.message : String(error);
        return ([
            'ECONNABORTED',
            'ECONNRESET',
            'ENOTCONN',
            'EPIPE',
            'ERR_GENERIC_CLIENT',
            'ERR_NOT_CONNECTED',
            'ERR_SOCKET_CLOSED',
            'ERR_STREAM_DESTROYED',
            'ETIMEDOUT',
        ].includes(code) ||
            /No SFTP connection available|Unexpected (?:close|end) event|socket (?:closed|disconnected)|write after end/i.test(message));
    }
    async executeWithReconnect(operationName, operation) {
        await this.connect();
        try {
            return await operation(this.client);
        }
        catch (error) {
            if (!this.isConnectionFailure(error)) {
                throw error;
            }
            this.connection.console.warn(`SFTP connection lost during ${operationName}; reconnecting and retrying once`);
            await this.reconnect();
            return operation(this.client);
        }
    }
    async reconnect() {
        if (this.reconnectPromise) {
            return this.reconnectPromise;
        }
        this.reconnectPromise = this.resetConnection();
        try {
            await this.reconnectPromise;
        }
        finally {
            this.reconnectPromise = null;
        }
    }
    async resetConnection() {
        await this.disconnect();
        await this.connect();
    }
    async uploadFile(localPath) {
        try {
            // Use ConfigManager to get remote path (respects context setting)
            const remotePath = this.configManager.getRemotePath(localPath);
            if (!remotePath) {
                this.connection.console.warn(`File is outside context path: ${localPath}`);
                return;
            }
            const remoteDir = path.posix.dirname(remotePath);
            await this.executeWithReconnect('file upload', async (client) => {
                // Ensure remote directory exists
                await client.mkdir(remoteDir, true);
                // Upload file
                await client.put(localPath, remotePath);
            });
            this.connection.console.log(`Uploaded: ${localPath} -> ${remotePath}`);
        }
        catch (error) {
            throw new Error(`Failed to upload file: ${error}`);
        }
    }
    async downloadFile(localPath) {
        try {
            const remotePath = this.configManager.getRemotePath(localPath);
            if (!remotePath) {
                this.connection.console.warn(`File is outside context path: ${localPath}`);
                return;
            }
            const localDir = path.dirname(localPath);
            // Ensure local directory exists
            if (!fs.existsSync(localDir)) {
                fs.mkdirSync(localDir, { recursive: true });
            }
            // Download file
            await this.executeWithReconnect('file download', (client) => client.get(remotePath, localPath));
            this.connection.console.log(`Downloaded: ${remotePath} -> ${localPath}`);
        }
        catch (error) {
            throw new Error(`Failed to download file: ${error}`);
        }
    }
    async uploadFolder(localFolderPath) {
        try {
            const remoteFolderPath = this.configManager.getRemotePath(localFolderPath);
            if (!remoteFolderPath) {
                this.connection.console.warn(`Folder is outside context path: ${localFolderPath}`);
                return;
            }
            // Upload directory recursively
            await this.executeWithReconnect('folder upload', (client) => client.uploadDir(localFolderPath, remoteFolderPath));
            this.connection.console.log(`Uploaded folder: ${localFolderPath} -> ${remoteFolderPath}`);
        }
        catch (error) {
            throw new Error(`Failed to upload folder: ${error}`);
        }
    }
    async downloadFolder(localFolderPath) {
        try {
            const remoteFolderPath = this.configManager.getRemotePath(localFolderPath);
            if (!remoteFolderPath) {
                this.connection.console.warn(`Folder is outside context path: ${localFolderPath}`);
                return;
            }
            // Ensure local directory exists
            if (!fs.existsSync(localFolderPath)) {
                fs.mkdirSync(localFolderPath, { recursive: true });
            }
            // Download directory recursively
            await this.executeWithReconnect('folder download', (client) => client.downloadDir(remoteFolderPath, localFolderPath));
            this.connection.console.log(`Downloaded folder: ${remoteFolderPath} -> ${localFolderPath}`);
        }
        catch (error) {
            throw new Error(`Failed to download folder: ${error}`);
        }
    }
    async syncFolder(localFolderPath) {
        try {
            const remoteFolderPath = this.configManager.getRemotePath(localFolderPath);
            if (!remoteFolderPath) {
                this.connection.console.warn(`Folder is outside context path: ${localFolderPath}`);
                return;
            }
            // Upload directory (this will sync local to remote)
            await this.executeWithReconnect('folder sync', (client) => client.uploadDir(localFolderPath, remoteFolderPath));
            this.connection.console.log(`Synced folder: ${localFolderPath} -> ${remoteFolderPath}`);
        }
        catch (error) {
            throw new Error(`Failed to sync folder: ${error}`);
        }
    }
    async listRemoteFiles(remotePath) {
        try {
            const list = await this.executeWithReconnect('remote listing', (client) => client.list(remotePath));
            return list.map((item) => item.name);
        }
        catch (error) {
            throw new Error(`Failed to list remote files: ${error}`);
        }
    }
    async deleteRemoteFile(remotePath) {
        try {
            await this.executeWithReconnect('remote file deletion', (client) => client.delete(remotePath));
            this.connection.console.log(`Deleted remote file: ${remotePath}`);
        }
        catch (error) {
            throw new Error(`Failed to delete remote file: ${error}`);
        }
    }
    async close() {
        await this.disconnect();
    }
}
exports.SftpClient = SftpClient;
//# sourceMappingURL=sftp-client.js.map