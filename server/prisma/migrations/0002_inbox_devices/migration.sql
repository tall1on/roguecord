BEGIN TRANSACTION;
DROP TRIGGER dm_forget_device;
ALTER TABLE dm_prekeys RENAME TO old_prekeys;
CREATE TABLE dm_prekeys (
  owner TEXT NOT NULL, device TEXT NOT NULL, batch TEXT NOT NULL,
  signature TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(owner,device)
);
INSERT INTO dm_prekeys SELECT owner,device,batch,signature,used FROM old_prekeys;
DROP TABLE old_prekeys;
CREATE TRIGGER dm_forget_device AFTER DELETE ON dm_members
  BEGIN DELETE FROM dm_prekeys WHERE owner=OLD.fingerprint; END;

ALTER TABLE dm_queue RENAME TO old_queue;
CREATE TABLE dm_queue (
  sender TEXT NOT NULL, recipient TEXT NOT NULL, id TEXT NOT NULL,
  body TEXT NOT NULL, device TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(sender,recipient,id,device)
);
INSERT INTO dm_queue SELECT sender,recipient,id,body,coalesce(device,'')
  FROM old_queue LEFT JOIN dm_prekeys ON owner=recipient ORDER BY old_queue.rowid;
DROP TABLE old_queue;
CREATE INDEX dm_inbox ON dm_queue(recipient,device);
COMMIT;
