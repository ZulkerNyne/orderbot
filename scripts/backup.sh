#!/bin/bash
# Daily backup of OrderBot data
# Add to cron: 0 3 * * * /root/orderbot/scripts/backup.sh

BACKUP_DIR="/root/backups/orderbot"
DATA_DIR="/root/orderbot/data"
DATE=$(date +%Y-%m-%d_%H%M)

mkdir -p "$BACKUP_DIR"

tar -czf "$BACKUP_DIR/data-$DATE.tar.gz" -C "$DATA_DIR" .

# Keep only last 30 days
find "$BACKUP_DIR" -name "data-*.tar.gz" -mtime +30 -delete

echo "Backup complete: $BACKUP_DIR/data-$DATE.tar.gz"
