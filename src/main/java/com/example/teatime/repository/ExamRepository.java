package com.example.teatime.repository;

import com.example.teatime.model.entity.ExamEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface ExamRepository extends JpaRepository<ExamEntity, UUID> {

    List<ExamEntity> findByUserIdOrderByCreatedAtDesc(UUID userId);

    List<ExamEntity> findByBloomLevel(String bloomLevel);

    Optional<ExamEntity> findByIdAndUserId(UUID id, UUID userId);
}
