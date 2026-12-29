#!/usr/bin/env node
import {
  main
} from "./chunk-7D53CHTA.mjs";
import "./chunk-XMKPRXOC.mjs";
import "./chunk-OTSZ7LFB.mjs";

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
