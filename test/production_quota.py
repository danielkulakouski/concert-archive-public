import sqlite3,pathlib,tempfile,concurrent.futures,threading
root=pathlib.Path(__file__).resolve().parent.parent
sql=(root/'migrations/0003_archive_controls.sql').read_text()
tmp=tempfile.TemporaryDirectory()
path=tmp.name+'/db.sqlite'
c=sqlite3.connect(path)
c.executescript("CREATE TABLE pilot_slot(size INT); INSERT INTO pilot_slot VALUES(400000000); CREATE TABLE pilot_local_slot(size INT); INSERT INTO pilot_local_slot VALUES(300000000);")
c.executescript(sql)
media_sql="INSERT INTO archive_media(sha256,md5,size,filename,recorded_at,mime) VALUES(?,?,?,?,?,'video/quicktime')"
def media(db,sha,size):
    db.execute(media_sql,(sha,'a'*32,size,'test.mov','2026-01-01T12:00:00Z'))
def fails(call,reason):
    try: call()
    except sqlite3.IntegrityError as e: assert reason in str(e),str(e)
    else: raise AssertionError(reason)
fails(lambda:media(c,'a'*64,1),'uploads_disabled')
fails(lambda:c.execute("INSERT INTO archive_ai_claims(frame_sha256,model_revision) VALUES(?,'v1')",('a'*64,)),'ai_disabled')
c.execute("UPDATE archive_controls SET uploads_enabled=1,ai_enabled=1,capacity_bytes=700000100,ai_daily_neurons=200,upload_daily_requests=2,upload_daily_bytes=1000")
c.commit()
# Race two 60-byte reservations for remaining 100 bytes; only one may win.
barrier=threading.Barrier(2)
def attempt(sha):
    with sqlite3.connect(path,timeout=10) as db:
        barrier.wait()
        try: media(db,sha,60);return True
        except sqlite3.IntegrityError as e: assert 'archive_capacity_exceeded' in str(e);return False
with concurrent.futures.ThreadPoolExecutor(2) as pool: assert sorted(pool.map(attempt,['a'*64,'b'*64]))==[False,True]
sha=c.execute('SELECT sha256 FROM archive_media').fetchone()[0]
assert c.execute('SELECT pilot_reserved_bytes,production_reserved_bytes FROM archive_capacity').fetchone()==(700000000,60)
fails(lambda:c.execute("UPDATE archive_media SET size=1"),'immutable_reservation')
fails(lambda:c.execute("DELETE FROM archive_media"),'reservation_release_requires_admin_reconciliation')
attempt_sql="INSERT INTO archive_upload_attempts(id,sha256,issued_at) VALUES(?,?,?)"
c.execute(attempt_sql,('x'*32,sha,1000))
fails(lambda:c.execute(attempt_sql,('y'*32,sha,1100)),'upload_cooldown')
c.execute(attempt_sql,('z'*32,sha,1901))
fails(lambda:c.execute(attempt_sql,('w'*32,sha,2902)),'daily_upload_requests')
ai_sql="INSERT INTO archive_ai_claims(frame_sha256,model_revision) VALUES(?,'v1')"
c.execute(ai_sql,('a'*64,));c.execute(ai_sql,('b'*64,))
fails(lambda:c.execute(ai_sql,('c'*64,)),'daily_ai_budget_exceeded')
assert c.execute("SELECT SUM(reserved_neurons) FROM archive_ai_claims").fetchone()[0]==200
c.commit()
print('Production control tests: disabled switches, concurrent capacity, pilot accounting, immutability, retry/AI limits passed.')

