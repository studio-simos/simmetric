// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Embedded RSA public key for license JWT verification (RS256).
 *
 * This is the PUBLIC half of the Simmetric Chat license signing keypair. The
 * matching PRIVATE key lives only in the separate `simmetric-license-tool`
 * repository — it is NEVER committed here. Because this is a public key, it is
 * safe to ship in the source distribution: anyone can verify a license, but no
 * one (including customers running the source on-prem) can mint one.
 *
 * There is no runtime env override: `licenseService.ts` reads this constant
 * (plus `LICENSE_PUBLIC_KEY_RING` for key-id rotation) directly, and no
 * `LICENSE_PUBLIC_KEY` / `LICENSE_PUBLIC_KEY_PATH` variable is declared in the
 * env schema.
 *
 * If you need to rotate the keypair, generate a new pair in the license tool,
 * replace this constant, and re-issue all outstanding enterprise licenses.
 */
export const LICENSE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAmkuI00AoIVk9pEPnc//1
9aRjnG4gS4ZCp6Q88XuE10A2tTHKblpjGAp9WDxD9i5pVIM1fv498URUWgCiPo0o
js+1tc10RzjQXUWe0owBcYvXVejdirk9Hky/Sm7Kdl4Yo19zIg+7xCeUX7HkLRge
YQbL1O/XVKq1zvp06ldXK2Jf8trsUNc/F2N4f3lEn1+rNZLe8usu1p6+SgjlVO/K
hEjSmBL+FjbXw0oboz/ou3VZZEZm/jIYUXZr3DMT+Dr+qOdsMRvrDgQSARAM+3G3
/RV6aieSW8PgAry7cFPPDcbpIQHrCTpKY2EA/JqsO0VJ4T/jPds0a6DeY29QGCEm
SwIDAQAB
-----END PUBLIC KEY-----
`;

   /** Il Ring dei licenziatari (l'attività cross-repo della Fase 02): kid → chiave pubblica PEM.
    * Le voci si AGGIUNGONO (mai rimosse — Pitfall 8: nessun limite di rimozione). Guarda:
    * - 2a3e8ed3 = la chiave legata alla licenza reale (l'era del tool, già incorporata sopra)
    * - a29e2c4d = la chiave ADOPTATA della console (il registro attivo — la chiave più lunga 3072-bit) */
   export const LICENSE_PUBLIC_KEY_RING: Record<string, string> = {
     "2a3e8ed3": LICENSE_PUBLIC_KEY_PEM, // la stessa già incorporata da te in precedenza
     a29e2c4d: `-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAg1A63l/eURwmXhJ1CIUf
v/p2S1rhSGzHTvEji31APmjW4lE/t71fAr/9eaOcx1KfMlylkE416sHHFheSFu3J
vp317chpRmpQDRJFy6v2DOaVlgeekd13mwoR2e+qE6MwzCIe87EW3GEaDoL+BtWj
U/rsBmxDgrGIiNNyuekMSK/DI8hpUaTcN6U7MBf5UnHgR0Uf8EjH0vecZhFKrYMf
8zZJnw0usuUHazJHqI/RaFFxSlMnLhjxERBjGdPg1bgz1CcKZxQ8yb2pK8U6oozg
NhH+IP8Py8TV9muonudfHmmbShxZ58JNF9a3m/i0P1e6b+nrXu+uKSvO27i38OxZ
glASa/t3SKjDr2ktNLfU1HnQbDLfXAaWHTtMNe+TH3a9OK5OeNULgqPwHDQ8RPbF
OeH+OY/j/S1yrlVS1nG9arJmM9ZtRi9eVfe1aXEf/BZKFIdrTGXGVxn4pzeRogjf
tJUyWf/NvBphthpsoS2cC0qbsgsjfsE4fOantVhvzzxTAgMBAAE=
-----END PUBLIC KEY-----`,
   };