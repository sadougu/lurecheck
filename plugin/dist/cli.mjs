#!/usr/bin/env node
import {
  main
} from "./chunk-F6P3NRPB.mjs";
import "./chunk-XDQDC2GX.mjs";
import "./chunk-OFBMGLP3.mjs";
import "./chunk-7ICLZD6E.mjs";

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
