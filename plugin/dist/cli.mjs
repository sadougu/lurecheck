#!/usr/bin/env node
import {
  main
} from "./chunk-P2FDZZSS.mjs";
import "./chunk-LSPWMSYN.mjs";
import "./chunk-IP7E74YR.mjs";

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
