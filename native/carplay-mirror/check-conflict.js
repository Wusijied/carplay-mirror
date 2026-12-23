#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0
/* Refuse install while waze-on-cluster or the Dashboard map mirror owns the
 * cluster slot. Store rolls the install back on non-zero exit. */
'use strict';
var fs = require('fs');
var conflicts = ['/var/opt/waze-on-cluster/current', '/var/opt/carplay-map/current'];
for (var i = 0; i < conflicts.length; i++) {
    if (fs.existsSync(conflicts[i])) {
        console.error('carplay-mirror: refused — ' + conflicts[i] + ' exists (same cluster slot). Uninstall it first.');
        process.exit(1);
    }
}
process.exit(0);
