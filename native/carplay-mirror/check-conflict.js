#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0
/* Refuse install while the Dashboard map mirror (carplay-map, another
 * capture producer) owns the cluster slot. waze-on-cluster (Maps on
 * Cluster background map stream) coexists since 0.4.18 via arbitration.
 * Store rolls the install back on non-zero exit. */
'use strict';
var fs = require('fs');
var conflicts = ['/var/opt/carplay-map/current'];
for (var i = 0; i < conflicts.length; i++) {
    if (fs.existsSync(conflicts[i])) {
        console.error('carplay-mirror: refused — ' + conflicts[i] + ' exists (same cluster slot). Uninstall it first.');
        process.exit(1);
    }
}
process.exit(0);
