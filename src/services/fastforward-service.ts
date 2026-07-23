
import {serializeBrotli} from "@stardust-collective/dag4-keystore";
import chalk from "chalk";
import fs from "node:fs";
import http from "node:http";
import 'json-bigint-patch';
import path from "node:path";

import {clm} from "../clm.js";
import {configStore} from "../config-store.js";
import {promptHelper} from "../helpers/prompt-helper.js";
import {shellService} from "./shell-service.js";

const CHUNK_SIZE = 20_000;

// Some Tessellation L0 nodes emit a response with BOTH Content-Length and
// Transfer-Encoding, which is illegal HTTP/1.1 and makes undici (global fetch)
// hard-abort with an HTTPParserError. Browsers tolerate it by ignoring
// Content-Length; Node's core http parser will too with insecureHTTPParser.
// Scope this leniency to the direct source-node fallback only — never the LB.
function fetchJsonLenient(url: string): Promise<any> {
    return new Promise((resolve, reject) => {
        http.get(url, {insecureHTTPParser: true}, (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (c) => { body += c; });
            res.on('end', () => {
                try { resolve(JSON.parse(body)); } catch (error) { reject(error); }
            });
        }).on('error', reject);
    });
}

export class FastforwardService {

    private readonly dataDir: string;
    private readonly lbUrl: string;
    private readonly network: string;
    private readonly tmpDir: string;

    constructor() {

        const {projectDir} = configStore.getProjectInfo();
        const {type} = configStore.getNetworkInfo();

        this.network = type;
        this.dataDir = path.join(projectDir, 'gl0', 'data');
        this.tmpDir = path.join(projectDir, 'gl0', 'data', 'tmp');

        fs.mkdirSync(this.tmpDir, {recursive: true});

        // const env = configStore.getEnvNetworkInfo(type);

        this.lbUrl = `https://l0-lb-${this.network}.constellationnetwork.io`;
        // this.lbUrl = `http://${env.CL_L0_PEER_HTTP_HOST}:${env.CL_L0_PEER_HTTP_PORT}`;
    }

    static async synctoLatestSnapshot() {
        const ffs = new FastforwardService();
        await ffs.runFastForwardSnapshot().catch(async (error) => {

            clm.debug(error);

            // const {projectDir} = configStore.getProjectInfo();

            // const dataDir = path.join(projectDir, 'gl0', 'data', 'incremental_snapshot', 'ordinal');

            // if (fs.existsSync(dataDir) && fs.readdirSync(dataDir).length > 0) {
            //     clm.warn('Failed to fast forward to latest snapshot. Skipping...');
            //     await promptHelper.doYouWishToContinue();
            //     return;
            // }

            clm.error('Failed to fast forward to latest snapshot. Please try again later or skip this step when prompted.');
        })
    }

    async runFastForwardSnapshot() {

        const [ordinal, snapshotIncremental, snapshotInfo] = await this.fetchLatestSnapshot();

        const compressedSnapshotIncremental = await serializeBrotli(snapshotIncremental);
        const compressedSnapshotInfo = await serializeBrotli(snapshotInfo);

        const hash = await this.fetchSnapshotHash(ordinal);

        // clm.debug('hash', Buffer.from(jsSha256.sha256(compressedSnapshotIncremental)).toString('hex'));

        const snapshotInfoDir = path.join(this.dataDir, 'snapshot_info');
        fs.mkdirSync(snapshotInfoDir, { recursive: true });

        const ordinalDir = path.join(snapshotInfoDir, ordinal.toString());
        clm.debug('Saving compressedSnapshotInfo to: ' + ordinalDir);
        fs.writeFileSync(ordinalDir, compressedSnapshotInfo);

        clm.debug('Saving compressedSnapshotIncremental to: ' + this.tmpDir);
        fs.writeFileSync(path.join(this.tmpDir, ordinal.toString() + '.c'), compressedSnapshotIncremental);

        await this.saveSnapshotFiles(ordinal.toString(), hash);

        clm.postStep(`✅ Fastforward to snapshot ${chalk.bold(ordinal)} completed.`);
    }

    private async fetchLatestSnapshot() {
        const processResult = (d: {value: { ordinal: number }}[]) => {
            const {ordinal} = d[0].value;
            clm.debug('fetchLatestSnapshot - ' + chalk.cyan(ordinal));
            return [ordinal,d[0],d[1]] as [number,object,object]
        }

        const url = `${this.lbUrl}/global-snapshots/latest/combined?source_node=true&sticky=false`;
        clm.debug('Fetching latest snapshot from a source node: ' + chalk.cyan(url));
        return fetch(url)
            .then(res => res.json())
            .then(processResult)
            .catch(() => {
                const url = `${this.lbUrl}/global-snapshots/latest/combined?sticky=false`;
                clm.debug('FALLBACK: Fetching latest snapshot from cluster: ' + chalk.cyan(url));
                return fetch(url).then(res => res.json()).then(processResult)
            })
            .catch(() => {
                const {type} = configStore.getNetworkInfo();
                const {CL_L0_PEER_HTTP_HOST, CL_L0_PEER_HTTP_PORT} = configStore.getEnvNetworkInfo(type);
                const url = `http://${CL_L0_PEER_HTTP_HOST}:${CL_L0_PEER_HTTP_PORT}/global-snapshots/latest/combined`;
                clm.debug('FALLBACK: Fetching latest snapshot from source node: ' + chalk.cyan(url));
                return fetchJsonLenient(url).then(processResult)
            })
    }

    private async fetchSnapshot(ordinal: number): Promise<string> {
        const url = `${this.lbUrl}/global-snapshots/${ordinal}`;
        clm.debug('Fetching latest snapshot ordinal from: ' + url);
        return fetch(url).then(res => res.json());
    }

    private async fetchSnapshotHash(ordinal: number): Promise<string> {
        const url = `${this.lbUrl}/global-snapshots/${ordinal}/hash`;
        const hash = await fetch(url).then(res => res.json());
        clm.debug('fetchLatestSnapshotHash: ' + chalk.cyan(hash));
        return hash;
    }

    private async saveSnapshotFiles(ordinal: string, hash: string) {

        const fileName = ordinal + '.c';
        const ordinalFile = path.join(this.tmpDir, fileName);
        if (!fs.existsSync(ordinalFile)) {
            clm.error(`File ${ordinalFile} does not exist.`);
        }

        const ordinalRounded = Math.floor(Number(ordinal) / CHUNK_SIZE) * CHUNK_SIZE;

        const hashSubdir = path.join(hash.slice(0, 3), hash.slice(3, 6));
        // const snapshotInfoDir = path.join(OUTPUT_DIR, 'snapshot-info');
        const incrementalSnapshotDir = path.join(this.dataDir, 'incremental_snapshot');
        const hashDir = path.join(incrementalSnapshotDir, 'hash', hashSubdir);
        const ordinalDir = path.join(incrementalSnapshotDir, 'ordinal', ordinalRounded.toString());

        try {
            fs.mkdirSync(hashDir, {recursive: true});
        }
        catch {
            await shellService.runCommand(`sudo mkdir -p ${hashDir}`);
        }

        try {
            fs.mkdirSync(ordinalDir, {recursive: true});
        }
        catch {
            await shellService.runCommand(`sudo mkdir -p ${ordinalDir}`);
        }

        const destOrdinalFile = path.join(ordinalDir, ordinal);

        if (fs.existsSync(destOrdinalFile)) {
            clm.warn(`Snapshot ${destOrdinalFile} already exists. Skipping...`);
            return;
        }

        clm.debug(`Saving snapshot ${ordinal} to ${destOrdinalFile}`);
        fs.copyFileSync(ordinalFile, destOrdinalFile);

        const hashFile = path.join(hashDir, hash);
        clm.debug(`Saving hashFile to ${hashFile}`);
        fs.linkSync(destOrdinalFile, hashFile);

        clm.debug(`Saving snapshot version to ${path.join(this.dataDir, 'snapshot-version')}`);
        fs.writeFileSync(path.join(this.dataDir, 'snapshot-version'), `${this.network}:${ordinal}`);
    }
}

