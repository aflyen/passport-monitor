# passport-monitor

Overvåker politiets passbestilling og sender push-varsel via ntfy når en tidligere time dukker opp.

## Krav

- Node.js v20.6+ (med nvm anbefalt)
- Docker + Docker Compose (kun hvis du vil selvhoste ntfy)

---

## Oppsett

### 1. Installer avhengigheter

```bash
npm install
```

### 2. Konfigurer miljøvariabler

Kopier eksempelfilen og fyll inn verdiene dine:

```bash
cp .env.example .env
```

`.env`:

```
BRANCH_ID=<branch-id fra politiets bookingside>
SERVICE_PUBLIC_ID=<servicePublicId fra politiets bookingside>
CUSTOM_SLOT_LENGTH=10
NTFY_URL=https://ntfy.sh/<ditt-hemmelige-topic>
```

> Finn `BRANCH_ID` og `SERVICE_PUBLIC_ID` ved å åpne politiets timebestilling i nettleseren, trykke F12 → Network og se på API-kallet som henter ledige datoer. De ligger i URL-en omtrent slik: `/branches/<BRANCH_ID>/dates;servicePublicId=<SERVICE_PUBLIC_ID>;customSlotLength=10`.
> Begge id-ene skal normalt være 64 tegn med tall/bokstavene `a-f`.

### 3. Velg ntfy-metode

**Standard — ntfy.sh (enklest, ingen server nødvendig)**

Bruk den offentlige tjenesten med et tilfeldig topic-navn:

```
NTFY_URL=https://ntfy.sh/<ditt-hemmelige-topic>
```

Installer [ntfy-appen](https://ntfy.sh/) på mobilen og abonner på samme topic-navn.

**Alternativ — selvhostet ntfy med Docker**

Hvis du heller vil kjøre ntfy lokalt, opprett `docker-compose.yml` i prosjektmappen:

```yaml
services:
  ntfy:
    image: binwiederhier/ntfy
    command: serve
    ports:
      - "8081:80"
    volumes:
      - ntfy-data:/var/lib/ntfy
    restart: unless-stopped

volumes:
  ntfy-data:
```

Start containeren:

```bash
docker compose up -d
```

Verifiser at den kjører:

```bash
docker compose ps
docker compose logs ntfy
```

Web-UI tilgjengelig på `http://localhost:8081`.

Bruk lokal ntfy-server i `.env`:

```
NTFY_URL=http://localhost:8081/<ditt-hemmelige-topic>
```

For mobiltilgang: installer Tailscale på mobil og bruk Tailscale-adressen til maskinen.

### 4. Test kjøring

```bash
npm start
```

Eller direkte:

```bash
node --env-file=.env monitor.js
```

Forventet output:

```
[2026-05-13T08:00:00.000Z] Sjekker ledige timer...
Tidligste: 21. juli 2026
Ny tidligere time — sender varsel.
Varsel sendt: mandag 21. juli 2026
```

---

## Cron-oppsett

Kjør `crontab -e` og legg til (juster stier til ditt oppsett):

```cron
0 8,12,16,20 * * * cd /path/to/passport-monitor && /path/to/node --env-file=.env monitor.js >> /path/to/passport-monitor/monitor.log 2>&1
```

Finn riktige stier:

```bash
pwd        # prosjektmappe
which node # node-sti (viktig med nvm)
```

Verifiser at jobben er registrert:

```bash
crontab -l
```

Logg havner i `monitor.log` i prosjektmappen.

---

## Statsfil

`state.json` opprettes automatisk og holder styr på siste kjente tidligste time:

```json
{
  "earliestSlot": "2026-07-21T00:00:00.000Z",
  "checkedAt": "2026-05-13T08:00:00.000Z"
}
```

Slett filen for å resette — varsel sendes ved neste kjøring uansett.
