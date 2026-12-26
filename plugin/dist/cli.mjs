#!/usr/bin/env node
import {
  main
} from "./chunk-UDYYMH4U.mjs";
import "./chunk-YN53KXMV.mjs";
import "./chunk-WVELYQDN.mjs";

// src/bin.ts
main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (err) => {
    console.error(`lurecheck: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
);
