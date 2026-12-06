import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';

import config from '../../config/index.js';

// Ejecuta SUMO por línea de comandos (sin interfaz gráfica) y deja las salidas XML en runDir.
//
// Salidas:
//   stats.xml     → autos cargados, insertados, en ruta, esperando y teletransportados
//   tripinfo.xml  → un registro por viaje, incluidos los que NO terminaron (write-unfinished)
//   queue.xml     → largo de la fila por pista cada 10 s
//   edges.xml     → por calle (lo define el .add.xml)
export const runSumo = ({ netFile, demandFile, addFile, scale, runDir, endSec }) =>
    new Promise((resolve, reject) => {
        const args = [
            '--net-file', netFile,
            '--route-files', demandFile,
            '--additional-files', addFile,
            '--begin', '0',
            '--end', String(endSec),
            '--scale', String(scale),
            '--seed', String(config.sumo.seed),
            '--device.rerouting.probability', '1',
            '--device.rerouting.period', '60',
            '--time-to-teleport', String(config.sumo.teleportSec),
            '--statistic-output', path.join(runDir, 'stats.xml'),
            '--tripinfo-output', path.join(runDir, 'tripinfo.xml'),
            '--tripinfo-output.write-unfinished', 'true',
            '--queue-output', path.join(runDir, 'queue.xml'),
            '--queue-output.period', String(config.sumo.queuePeriodSec),
            '--no-step-log', 'true',
            '--duration-log.disable', 'true',
            '--error-log', path.join(runDir, 'sumo.log'),
        ];

        const started = Date.now();
        let stderr = '';
        let child;

        try {
            child = spawn(config.sumo.bin, args, { cwd: runDir });
        } catch (error) {
            return reject(error);
        }

        const timer = setTimeout(() => {
            child.kill('SIGKILL');
            reject(Object.assign(new Error(`SUMO superó ${config.sumo.timeoutSec} s`), { code: 'SUMO_TIMEOUT' }));
        }, config.sumo.timeoutSec * 1000);

        child.stderr.on('data', (d) => {
            stderr += d.toString();
        });

        child.on('error', (error) => {
            clearTimeout(timer);
            if (error.code === 'ENOENT') {
                return reject(Object.assign(new Error(`No se encontró SUMO en "${config.sumo.bin}". Revisa SUMO_BIN.`), { code: 'SUMO_NOT_FOUND' }));
            }
            reject(error);
        });

        child.on('close', (code) => {
            clearTimeout(timer);
            const runtimeSec = Math.round((Date.now() - started) / 100) / 10;
            if (code !== 0) {
                const log = fs.existsSync(path.join(runDir, 'sumo.log')) ? fs.readFileSync(path.join(runDir, 'sumo.log'), 'utf8') : '';
                const detail = (log || stderr).trim().split('\n').slice(-5).join(' | ');
                return reject(Object.assign(new Error(`SUMO terminó con código ${code}: ${detail}`), { code: 'SUMO_FAILED' }));
            }
            resolve({ runtimeSec });
        });
    });
